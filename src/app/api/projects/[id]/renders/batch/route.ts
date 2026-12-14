import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  buildRenderIdempotencyKey,
  hashCaptionPayload,
  hashRenderSettings,
} from "@/lib/jobs/state-machine";
import { enqueueRenderClip } from "@/lib/queue/queues";
import {
  parseCaptionSegmentsJson,
  parseRenderSettingsJson,
  serializeRenderOutput,
} from "@/lib/serializers";
import {
  ALLOWED_ASPECT_RATIOS,
  validateClipEditConstraints,
  type AspectRatio,
} from "@/lib/validation/clip";

export const runtime = "nodejs";

function normalizeAspect(raw?: string | null): AspectRatio {
  if (raw && (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(raw)) {
    return raw as AspectRatio;
  }
  return "9:16";
}

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: { sourceVideo: true },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (project.isDemoData || !project.sourceVideo) {
    return NextResponse.json(
      { error: "Upload a source video before batch rendering clips." },
      { status: 400 }
    );
  }

  const approvedCandidates = await prisma.clipCandidate.findMany({
    where: {
      projectId: project.id,
      status: { in: ["APPROVED", "RENDERED"] },
    },
    include: { edit: true },
    orderBy: [{ rank: "asc" }, { score: "desc" }],
  });

  if (approvedCandidates.length === 0) {
    return NextResponse.json(
      { error: "Approve at least one candidate clip before starting batch render." },
      { status: 400 }
    );
  }

  const queuedRenders = [];
  const reusedRenders = [];
  const errors: string[] = [];

  for (const candidate of approvedCandidates) {
    const activeEdit =
      candidate.edit ??
      (await prisma.clipEdit.create({
        data: {
          candidateId: candidate.id,
          startSec: candidate.startSec,
          endSec: candidate.endSec,
          titleText: candidate.title,
          captionTheme: project.defaultCaptionTheme,
          cropMode: candidate.suggestedCropMode,
          aspectRatio: normalizeAspect(
            candidate.suggestedAspectRatio || project.outputAspectRatio
          ),
          normalizeAudio: true,
          captionSegmentsJson: [],
        },
      }));

    const aspectRatio = normalizeAspect(activeEdit.aspectRatio);
    const parsedSettings = parseRenderSettingsJson(activeEdit.renderSettingsJson);
    const check = validateClipEditConstraints(
      {
        startSec: activeEdit.startSec,
        endSec: activeEdit.endSec,
        titleText: activeEdit.titleText,
        captionTheme: activeEdit.captionTheme,
        cropMode: activeEdit.cropMode,
        aspectRatio,
        customCropX: activeEdit.customCropX,
        customCropY: activeEdit.customCropY,
        customCropWidth: activeEdit.customCropWidth,
        customCropHeight: activeEdit.customCropHeight,
        normalizeAudio: activeEdit.normalizeAudio,
        captionSegments: parseCaptionSegmentsJson(activeEdit.captionSegmentsJson),
        renderSettings: parsedSettings,
      },
      project.sourceVideo.durationSec
    );

    if (!check.valid) {
      errors.push(`${candidate.title}: ${check.errors[0]}`);
      continue;
    }

    const renderSettingsHash = hashRenderSettings(parsedSettings);

    const idempotencyKey = buildRenderIdempotencyKey({
      candidateId: candidate.id,
      startSec: activeEdit.startSec,
      endSec: activeEdit.endSec,
      titleText: activeEdit.titleText,
      captionTheme: activeEdit.captionTheme,
      cropMode: activeEdit.cropMode,
      aspectRatio,
      customCropX: activeEdit.customCropX,
      customCropY: activeEdit.customCropY,
      customCropWidth: activeEdit.customCropWidth,
      customCropHeight: activeEdit.customCropHeight,
      normalizeAudio: activeEdit.normalizeAudio,
      captionsHash: hashCaptionPayload(activeEdit.captionSegmentsJson),
      renderSettingsHash,
    });

    const existing = await prisma.renderOutput.findUnique({
      where: { idempotencyKey },
      include: {
        processingJob: { select: { progress: true } },
        candidate: { select: { title: true } },
      },
    });

    if (
      existing &&
      (existing.status === "SUCCEEDED" ||
        existing.status === "QUEUED" ||
        existing.status === "PROCESSING")
    ) {
      reusedRenders.push(serializeRenderOutput(existing));
      continue;
    }

    const uniqueKey = existing ? `${idempotencyKey}:${randomUUID().slice(0, 6)}` : idempotencyKey;

    const created = await prisma.$transaction(async (tx) => {
      const job = await tx.processingJob.create({
        data: {
          projectId: project.id,
          clipCandidateId: candidate.id,
          type: "RENDER_CLIP",
          status: "QUEUED",
          maxAttempts: 2,
          idempotencyKey: `job:${uniqueKey}`,
          progress: 0,
          stageLabel: "Rendering",
          payload: { candidateId: candidate.id, clipEditId: activeEdit.id, aspectRatio },
        },
      });
      const render = await tx.renderOutput.create({
        data: {
          projectId: project.id,
          candidateId: candidate.id,
          clipEditId: activeEdit.id,
          processingJobId: job.id,
          status: "QUEUED",
          idempotencyKey: uniqueKey,
          title: activeEdit.titleText,
          aspectRatio,
          storageProvider: project.sourceVideo!.storageProvider,
          captionTheme: activeEdit.captionTheme,
          cropMode: activeEdit.cropMode,
          normalizeAudio: activeEdit.normalizeAudio,
        },
      });
      await tx.processingJob.update({
        where: { id: job.id },
        data: { renderOutputId: render.id },
      });
      return { job, render };
    });

    try {
      await enqueueRenderClip({
        processingJobId: created.job.id,
        projectId: project.id,
        candidateId: candidate.id,
        clipEditId: activeEdit.id,
        renderOutputId: created.render.id,
      });

      const savedRender = await prisma.renderOutput.findUniqueOrThrow({
        where: { id: created.render.id },
        include: {
          processingJob: { select: { progress: true } },
          candidate: { select: { title: true } },
        },
      });
      queuedRenders.push(serializeRenderOutput(savedRender));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Queue unavailable.";
      await prisma.$transaction([
        prisma.processingJob.update({
          where: { id: created.job.id },
          data: {
            status: "FAILED",
            errorCode: "QUEUE_UNAVAILABLE",
            errorMessage: `Unable to queue render job: ${msg}`,
            completedAt: new Date(),
          },
        }),
        prisma.renderOutput.update({
          where: { id: created.render.id },
          data: {
            status: "FAILED",
            errorCode: "QUEUE_UNAVAILABLE",
            errorMessage: `Unable to queue render job: ${msg}`,
          },
        }),
      ]);
      errors.push(`${candidate.title}: Render queue unavailable (${msg})`);
    }
  }

  if (queuedRenders.length > 0 && project.status !== "COMPLETE") {
    await prisma.project.update({
      where: { id: project.id },
      data: { status: "RENDERING" },
    });
  }

  if (queuedRenders.length === 0 && reusedRenders.length === 0 && errors.length > 0) {
    return NextResponse.json(
      {
        error: errors[0],
        queuedCount: 0,
        reusedCount: 0,
        queuedRenders: [],
        reusedRenders: [],
        errors,
      },
      { status: 503 }
    );
  }

  return NextResponse.json(
    {
      queuedCount: queuedRenders.length,
      reusedCount: reusedRenders.length,
      queuedRenders,
      reusedRenders,
      errors,
    },
    { status: queuedRenders.length > 0 ? 202 : 200 }
  );
}
