import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  buildRenderIdempotencyKey,
  hashCaptionPayload,
  hashRenderSettings,
} from "@/lib/jobs/state-machine";
import { createServiceLogger } from "@/lib/logger";
import { enqueueRenderClip, getWorkerHost } from "@/lib/queue/queues";
import {
  parseCaptionSegmentsJson,
  parseRenderSettingsJson,
  serializeProcessingJob,
  serializeRenderOutput,
} from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  ALLOWED_ASPECT_RATIOS,
  clipEditPatchSchema,
  validateClipEditConstraints,
  type AspectRatio,
} from "@/lib/validation/clip";

export const runtime = "nodejs";

const log = createServiceLogger("api-render");

function toAspectRatio(raw?: string | null): AspectRatio {
  if (raw && (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(raw)) {
    return raw as AspectRatio;
  }
  return "9:16";
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: { sourceVideo: true },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  if (project.isDemoData || !project.sourceVideo) {
    return NextResponse.json(
      {
        error:
          "Cannot render a clip without an uploaded source video. Create a new project and upload your own MP4/MOV/WebM video first.",
      },
      { status: 400 }
    );
  }

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
    include: { edit: true },
  });

  if (!candidate) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      body = JSON.parse(text) as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const forceRender = body.force === true;
  let activeEdit = candidate.edit;

  if (body.edit && typeof body.edit === "object") {
    const parsedEdit = clipEditPatchSchema.safeParse(body.edit);
    if (!parsedEdit.success) {
      return NextResponse.json(
        { error: parsedEdit.error.issues[0]?.message ?? "Invalid clip edit settings." },
        { status: 400 }
      );
    }
    const validation = validateClipEditConstraints(
      parsedEdit.data,
      project.sourceVideo.durationSec
    );
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.errors[0], errors: validation.errors },
        { status: 400 }
      );
    }
    const data = parsedEdit.data;
    activeEdit = await prisma.clipEdit.upsert({
      where: { candidateId: candidate.id },
      update: {
        startSec: data.startSec,
        endSec: data.endSec,
        titleText: data.titleText,
        captionTheme: data.captionTheme,
        cropMode: data.cropMode,
        aspectRatio: data.aspectRatio,
        customCropX: data.cropMode === "CUSTOM" ? (data.customCropX ?? 0) : null,
        customCropY: data.cropMode === "CUSTOM" ? (data.customCropY ?? 0) : null,
        customCropWidth:
          data.cropMode === "CUSTOM" ? (data.customCropWidth ?? 0.5625) : null,
        customCropHeight:
          data.cropMode === "CUSTOM" ? (data.customCropHeight ?? 1) : null,
        normalizeAudio: data.normalizeAudio,
        ...(data.captionSegments !== undefined
          ? { captionSegmentsJson: data.captionSegments }
          : {}),
        ...(data.renderSettings !== undefined
          ? {
              renderSettingsJson: JSON.parse(
                JSON.stringify(data.renderSettings)
              ) as Prisma.InputJsonValue,
            }
          : {}),
      },
      create: {
        candidateId: candidate.id,
        startSec: data.startSec,
        endSec: data.endSec,
        titleText: data.titleText,
        captionTheme: data.captionTheme,
        cropMode: data.cropMode,
        customCropX: data.cropMode === "CUSTOM" ? (data.customCropX ?? 0) : null,
        customCropY: data.cropMode === "CUSTOM" ? (data.customCropY ?? 0) : null,
        customCropWidth:
          data.cropMode === "CUSTOM" ? (data.customCropWidth ?? 0.5625) : null,
        customCropHeight:
          data.cropMode === "CUSTOM" ? (data.customCropHeight ?? 1) : null,
        aspectRatio: data.aspectRatio,
        normalizeAudio: data.normalizeAudio,
        captionSegmentsJson: data.captionSegments ?? [],
        renderSettingsJson: data.renderSettings
          ? (JSON.parse(JSON.stringify(data.renderSettings)) as Prisma.InputJsonValue)
          : undefined,
      },
    });
  }

  if (!activeEdit) {
    activeEdit = await prisma.clipEdit.create({
      data: {
        candidateId: candidate.id,
        startSec: candidate.startSec,
        endSec: candidate.endSec,
        titleText: candidate.title,
        captionTheme: project.defaultCaptionTheme,
        cropMode: candidate.suggestedCropMode,
        aspectRatio: toAspectRatio(
          candidate.suggestedAspectRatio || project.outputAspectRatio
        ),
        normalizeAudio: true,
        captionSegmentsJson: [],
      },
    });
  }

  const aspectRatio = toAspectRatio(activeEdit.aspectRatio);
  const parsedSettings = parseRenderSettingsJson(activeEdit.renderSettingsJson);
  const editValidation = validateClipEditConstraints(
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

  if (!editValidation.valid) {
    return NextResponse.json(
      { error: editValidation.errors[0], errors: editValidation.errors },
      { status: 400 }
    );
  }

  const renderSettingsHash = hashRenderSettings(parsedSettings);

  const baseIdempotencyKey = buildRenderIdempotencyKey({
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

  const existingRender = await prisma.renderOutput.findUnique({
    where: { idempotencyKey: baseIdempotencyKey },
    include: {
      processingJob: true,
      candidate: { select: { title: true } },
    },
  });

  if (existingRender && !forceRender) {
    if (
      existingRender.status === "QUEUED" ||
      existingRender.status === "PROCESSING"
    ) {
      return NextResponse.json({
        reused: true,
        renderOutput: serializeRenderOutput(existingRender),
        job: serializeProcessingJob(existingRender.processingJob),
      });
    }

    if (existingRender.status === "SUCCEEDED" && existingRender.storageKey) {
      const storage = getStorageAdapter();
      const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
        storage.getSignedDownloadUrl(existingRender.storageKey, {
          expiresInSeconds: 3600,
          disposition: "inline",
        }),
        storage.getSignedDownloadUrl(existingRender.storageKey, {
          expiresInSeconds: 3600,
          disposition: "attachment",
          downloadFilename: `clipforge-${candidate.id.slice(-6)}.mp4`,
        }),
        existingRender.thumbnailKey
          ? storage.getSignedDownloadUrl(existingRender.thumbnailKey, {
              expiresInSeconds: 3600,
              disposition: "inline",
            })
          : Promise.resolve(null),
      ]);
      return NextResponse.json({
        reused: true,
        renderOutput: serializeRenderOutput(existingRender, {
          previewUrl,
          downloadUrl,
          thumbnailUrl,
        }),
        job: serializeProcessingJob(existingRender.processingJob),
      });
    }
  }

  let jobId: string;
  let renderOutputId: string;

  if (
    existingRender &&
    (existingRender.status === "FAILED" || existingRender.status === "CANCELLED")
  ) {
    const host = getWorkerHost();
    host.clearJobCancelled(existingRender.processingJobId);

    let reset;
    try {
      reset = await prisma.$transaction(async (tx) => {
        const updatedJob = await tx.processingJob.update({
          where: { id: existingRender.processingJobId },
          data: {
            status: "QUEUED",
            attempts: 0,
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
            progress: 0,
            stageLabel: "Rendering",
            errorCode: null,
            errorMessage: null,
            startedAt: null,
            completedAt: null,
            durationMs: null,
          },
        });
        const updatedRender = await tx.renderOutput.update({
          where: { id: existingRender.id },
          data: {
            status: "QUEUED",
            title: activeEdit.titleText,
            aspectRatio,
            errorCode: null,
            errorMessage: null,
          },
        });
        if (project.status !== "COMPLETE") {
          await tx.project.update({
            where: { id: project.id },
            data: { status: "RENDERING" },
          });
        }
        return { updatedJob, updatedRender };
      }, { maxWait: 15_000, timeout: 25_000 });
    } catch (err) {
      if (
        existingRender.status === "CANCELLED" ||
        existingRender.processingJob?.status === "CANCELLED"
      ) {
        host.markJobCancelled(existingRender.processingJobId);
      }
      throw err;
    }
    jobId = reset.updatedJob.id;
    renderOutputId = reset.updatedRender.id;
  } else {
    const uniqueKey = forceRender
      ? `${baseIdempotencyKey}:${randomUUID().slice(0, 8)}`
      : baseIdempotencyKey;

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
          payload: {
            candidateId: candidate.id,
            clipEditId: activeEdit.id,
            aspectRatio,
          },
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

      if (candidate.status === "PROPOSED") {
        await tx.clipCandidate.update({
          where: { id: candidate.id },
          data: {
            status: "APPROVED",
            approvedAt: new Date(),
            approvedByUserId: user.id,
          },
        });
      }

      if (project.status !== "COMPLETE") {
        await tx.project.update({
          where: { id: project.id },
          data: { status: "RENDERING" },
        });
      }

      return { job, render };
    });

    jobId = created.job.id;
    renderOutputId = created.render.id;
  }

  try {
    await enqueueRenderClip({
      processingJobId: jobId,
      projectId: project.id,
      candidateId: candidate.id,
      clipEditId: activeEdit.id,
      renderOutputId,
    });

    const [savedJob, savedRender] = await Promise.all([
      prisma.processingJob.findUniqueOrThrow({ where: { id: jobId } }),
      prisma.renderOutput.findUniqueOrThrow({
        where: { id: renderOutputId },
        include: {
          processingJob: { select: { progress: true } },
          candidate: { select: { title: true } },
        },
      }),
    ]);

    log.info({
      event: "render.enqueued",
      projectId: project.id,
      candidateId: candidate.id,
      renderOutputId,
      aspectRatio,
      jobId,
    });

    return NextResponse.json(
      {
        reused: false,
        renderOutput: serializeRenderOutput(savedRender),
        job: serializeProcessingJob(savedJob),
      },
      { status: 202 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Queue unavailable.";
    await prisma.$transaction([
      prisma.processingJob.update({
        where: { id: jobId },
        data: {
          status: "FAILED",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: `Unable to queue render job: ${message}`,
          completedAt: new Date(),
        },
      }),
      prisma.renderOutput.update({
        where: { id: renderOutputId },
        data: {
          status: "FAILED",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: `Unable to queue render job: ${message}`,
        },
      }),
    ]);

    return NextResponse.json(
      {
        error: `Embedded SQLite worker queue unavailable (${message}). Please click Retry.`,
        renderOutputId,
        jobId,
      },
      { status: 503 }
    );
  }
}
