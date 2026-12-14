import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { createServiceLogger } from "@/lib/logger";
import { enqueueAgentPipeline } from "@/lib/queue/queues";
import {
  serializeAgentWorkflowRun,
  serializeProcessingJob,
} from "@/lib/serializers";
import { updateProjectSchema } from "@/lib/validation/upload";

export const runtime = "nodejs";

const log = createServiceLogger("api-reanalyze");

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: {
      sourceVideo: true,
      _count: { select: { transcriptSegments: true } },
    },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  if (project.isDemoData) {
    return NextResponse.json(
      {
        error:
          "Sample demo project uses static metadata. Create a new project with a real video upload to run the AI agents.",
      },
      { status: 400 }
    );
  }

  if (!project.sourceVideo || project._count.transcriptSegments === 0) {
    return NextResponse.json(
      {
        error:
          "Cannot run AI studio agents before audio extraction and transcription finish.",
      },
      { status: 400 }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.trim()) {
      body = JSON.parse(raw) as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsedSettings = updateProjectSchema.safeParse(body);
  if (!parsedSettings.success) {
    return NextResponse.json(
      {
        error:
          parsedSettings.error.issues[0]?.message ??
          "Invalid editing settings.",
      },
      { status: 400 }
    );
  }

  const existingActive = await prisma.processingJob.findFirst({
    where: {
      projectId: project.id,
      type: {
        in: [
          "IMPORT_MEDIA_URL",
          "EXTRACT_AND_TRANSCRIBE",
          "ANALYZE_CLIPS",
          "RUN_AGENT_PIPELINE",
        ],
      },
      status: { in: ["QUEUED", "PROCESSING"] },
    },
  });
  if (existingActive) {
    return NextResponse.json(
      {
        error: "An agent or analysis job is already in progress for this project.",
        job: serializeProcessingJob(existingActive),
      },
      { status: 409 }
    );
  }

  const env = getEnv();
  const effectiveInstructions =
    parsedSettings.data.editingInstructions !== undefined
      ? parsedSettings.data.editingInstructions?.trim() || null
      : project.editingInstructions;

  const { workflowRun, job } = await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: {
        status: "PLANNING",
        ...(parsedSettings.data.editingInstructions !== undefined
          ? { editingInstructions: effectiveInstructions }
          : {}),
        ...(parsedSettings.data.targetPlatform !== undefined
          ? { targetPlatform: parsedSettings.data.targetPlatform }
          : {}),
        ...(parsedSettings.data.outputAspectRatio !== undefined
          ? { outputAspectRatio: parsedSettings.data.outputAspectRatio }
          : {}),
        ...(parsedSettings.data.editingStyle !== undefined
          ? { editingStyle: parsedSettings.data.editingStyle }
          : {}),
        ...(parsedSettings.data.defaultCaptionTheme !== undefined
          ? { defaultCaptionTheme: parsedSettings.data.defaultCaptionTheme }
          : {}),
        ...(parsedSettings.data.desiredClipCount !== undefined
          ? { desiredClipCount: parsedSettings.data.desiredClipCount }
          : {}),
        ...(parsedSettings.data.transcriptionLanguage !== undefined
          ? { transcriptionLanguage: parsedSettings.data.transcriptionLanguage }
          : {}),
      },
    });

    const wfRun = await tx.agentWorkflowRun.create({
      data: {
        projectId: project.id,
        status: "QUEUED",
        providerName: env.AGENT_PROVIDER,
        providerMode: "Queued from studio",
        editingInstructions: effectiveInstructions,
        currentStage: "Queued for Project Director",
      },
    });

    const pJob = await tx.processingJob.create({
      data: {
        projectId: project.id,
        type: "RUN_AGENT_PIPELINE",
        status: "QUEUED",
        idempotencyKey: `agent-pipeline:${project.id}:${randomUUID()}`,
        progress: 0,
        stageLabel: "Running AI studio agents",
        payload: { workflowRunId: wfRun.id },
      },
    });

    return { workflowRun: wfRun, job: pJob };
  });

  try {
    await enqueueAgentPipeline({
      processingJobId: job.id,
      projectId: project.id,
      workflowRunId: workflowRun.id,
      editingInstructionsOverride: effectiveInstructions ?? undefined,
    });

    log.info({
      event: "project.reanalyze_agent_pipeline_queued",
      projectId: project.id,
      workflowRunId: workflowRun.id,
      jobId: job.id,
    });

    return NextResponse.json(
      {
        job: serializeProcessingJob(job),
        workflowRun: serializeAgentWorkflowRun(workflowRun),
      },
      { status: 202 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Queue unavailable.";
    await prisma.$transaction([
      prisma.processingJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: `Unable to enqueue agent workflow: ${message}`,
          completedAt: new Date(),
        },
      }),
      prisma.agentWorkflowRun.update({
        where: { id: workflowRun.id },
        data: {
          status: "FAILED",
          errorMessage: `Unable to enqueue agent workflow: ${message}`,
          completedAt: new Date(),
        },
      }),
      prisma.project.update({
        where: { id: project.id },
        data: { status: "FAILED" },
      }),
    ]);
    return NextResponse.json(
      { error: `Unable to enqueue AI agent workflow: ${message}` },
      { status: 503 }
    );
  }
}
