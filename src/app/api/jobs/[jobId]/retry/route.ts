import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  assertValidJobTransition,
  canRetryJobStatus,
} from "@/lib/jobs/state-machine";
import { createServiceLogger } from "@/lib/logger";
import {
  enqueueAgentPipeline,
  enqueueAnalyzeClips,
  enqueueExtractAndTranscribe,
  enqueueMediaUrlImport,
  enqueueRenderClip,
  getWorkerHost,
} from "@/lib/queue/queues";
import { serializeProcessingJob } from "@/lib/serializers";

export const runtime = "nodejs";

const log = createServiceLogger("api-job-retry");

export async function POST(
  _req: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { jobId } = await context.params;
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    include: {
      project: { select: { id: true, userId: true } },
      renderOutput: true,
    },
  });

  if (!job || job.project.userId !== user.id) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }

  if (!canRetryJobStatus(job.status)) {
    return NextResponse.json(
      { error: `Job cannot be retried while in status ${job.status}.` },
      { status: 409 }
    );
  }

  assertValidJobTransition(job.status, "QUEUED");

  const nextProjectStatus =
    job.type === "IMPORT_MEDIA_URL"
      ? "UPLOADING"
      : job.type === "EXTRACT_AND_TRANSCRIBE"
        ? "TRANSCRIBING"
        : job.type === "RUN_AGENT_PIPELINE"
          ? "PLANNING"
          : job.type === "ANALYZE_CLIPS"
            ? "ANALYZING"
            : "RENDERING";

  const nextStageLabel =
    job.type === "IMPORT_MEDIA_URL"
      ? "Importing source media"
      : job.type === "EXTRACT_AND_TRANSCRIBE"
        ? "Transcribing"
        : job.type === "RUN_AGENT_PIPELINE"
          ? "Running AI studio agents"
          : job.type === "ANALYZE_CLIPS"
            ? "Finding highlights"
            : "Rendering";

  let workflowRunIdToReset: string | null = null;
  if (job.type === "RUN_AGENT_PIPELINE") {
    const payload = job.payload as { workflowRunId?: string } | null;
    if (!payload?.workflowRunId) {
      return NextResponse.json(
        { error: "Missing workflowRunId metadata for retry." },
        { status: 400 }
      );
    }
    workflowRunIdToReset = payload.workflowRunId;
  }

  const host = getWorkerHost();
  host.clearJobCancelled(job.id);

  let updatedJob;
  try {
    updatedJob = await prisma.$transaction(async (tx) => {
      const j = await tx.processingJob.update({
        where: { id: job.id },
        data: {
          status: "QUEUED",
          attempts: 0,
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
          progress: 0,
          stageLabel: nextStageLabel,
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          durationMs: null,
        },
      });

      await tx.project.update({
        where: { id: job.projectId },
        data: { status: nextProjectStatus },
      });

      if (job.renderOutput) {
        await tx.renderOutput.update({
          where: { id: job.renderOutput.id },
          data: {
            status: "QUEUED",
            errorCode: null,
            errorMessage: null,
          },
        });
      }

      if (job.type === "RUN_AGENT_PIPELINE" && workflowRunIdToReset) {
        await tx.agentWorkflowRun.update({
          where: { id: workflowRunIdToReset },
          data: {
            status: "QUEUED",
            currentStage: "Retrying AI agent pipeline",
            errorMessage: null,
          },
        });
      }

      return j;
    }, { maxWait: 15_000, timeout: 25_000 });
  } catch (err) {
    if (job.status === "CANCELLED") {
      host.markJobCancelled(job.id);
    }
    throw err;
  }

  try {
    if (job.type === "IMPORT_MEDIA_URL") {
      const payload = job.payload as { sourceUrl?: string } | null;
      if (!payload?.sourceUrl) {
        return NextResponse.json(
          { error: "Missing sourceUrl payload for URL import retry." },
          { status: 400 }
        );
      }
      await enqueueMediaUrlImport({
        processingJobId: job.id,
        projectId: job.projectId,
        sourceUrl: payload.sourceUrl,
      });
    } else if (job.type === "EXTRACT_AND_TRANSCRIBE") {
      await enqueueExtractAndTranscribe({
        processingJobId: job.id,
        projectId: job.projectId,
      });
    } else if (job.type === "ANALYZE_CLIPS") {
      await enqueueAnalyzeClips({
        processingJobId: job.id,
        projectId: job.projectId,
      });
    } else if (job.type === "RUN_AGENT_PIPELINE") {
      await enqueueAgentPipeline({
        processingJobId: job.id,
        projectId: job.projectId,
        workflowRunId: workflowRunIdToReset!,
      });
    } else {
      if (!job.renderOutput || !job.clipCandidateId) {
        return NextResponse.json(
          { error: "Missing render metadata for retry." },
          { status: 400 }
        );
      }
      await enqueueRenderClip({
        processingJobId: job.id,
        projectId: job.projectId,
        candidateId: job.clipCandidateId,
        clipEditId: job.renderOutput.clipEditId,
        renderOutputId: job.renderOutput.id,
      });
    }

    const saved =
      (await prisma.processingJob.findUnique({ where: { id: updatedJob.id } })) ??
      updatedJob;

    log.info({
      event: "job.retried",
      jobId: saved.id,
      projectId: saved.projectId,
      type: saved.type,
    });

    return NextResponse.json({ job: serializeProcessingJob(saved) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Queue unavailable.";
    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        errorCode: "QUEUE_UNAVAILABLE",
        errorMessage: `Failed to enqueue retry: ${message}`,
        completedAt: new Date(),
      },
    });
    return NextResponse.json(
      { error: `Failed to enqueue retry: ${message}` },
      { status: 503 }
    );
  }
}
