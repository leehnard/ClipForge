import { randomUUID } from "crypto";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { probeMediaFile } from "@/lib/ffmpeg/probe";
import { extractVideoThumbnail } from "@/lib/ffmpeg/thumbnails";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import {
  enqueueExtractAndTranscribe,
  getWorkerHost,
  type ImportMediaUrlJobData,
  type JobExecutionContext,
} from "@/lib/queue/queues";
import { getStorageAdapter } from "@/lib/storage";
import { downloadRemoteMediaToStorage } from "@/lib/validation/source-url";

const log = createServiceLogger("worker-import-url");

export async function handleImportMediaUrl(
  data: ImportMediaUrlJobData,
  ctx?: JobExecutionContext
): Promise<void> {
  const { processingJobId, projectId, sourceUrl } = data;
  const startedAt = Date.now();
  const env = getEnv();
  const host = getWorkerHost();

  const dbJob = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
  });
  if (!dbJob) {
    throw new Error(`ProcessingJob ${processingJobId} not found.`);
  }
  if (dbJob.status === "SUCCEEDED" || dbJob.status === "CANCELLED") {
    return;
  }
  if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
    throw createAbortError("Media URL import aborted before start.");
  }

  await prisma.$transaction(async (tx) => {
    const started = await tx.processingJob.updateMany({
      where: { id: processingJobId, status: { not: "CANCELLED" } },
      data: {
        status: "PROCESSING",
        startedAt: dbJob.startedAt ?? new Date(),
        ...(ctx ? {} : { attempts: dbJob.attempts + 1 }),
        progress: 10,
        stageLabel: "Importing authorized source media",
        errorCode: null,
        errorMessage: null,
      },
    });
    if (
      started.count === 0 ||
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId)
    ) {
      throw createAbortError("Media URL import aborted before start.");
    }
    await tx.project.update({
      where: { id: projectId },
      data: { status: "UPLOADING" },
    });
  });

  const storage = getStorageAdapter();
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-import-"));
  let uploadedKey: string | null = null;

  try {
    const extMatch = /\.(mp4|mov|webm|mkv)(?:$|\?)/i.exec(sourceUrl);
    const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".mp4";
    const storageKey = `projects/${projectId}/source/${randomUUID()}${ext}`;
    const maxBytes = env.MAX_UPLOAD_SIZE_MB * 1024 * 1024;

    const downloaded = await downloadRemoteMediaToStorage({
      url: sourceUrl,
      storageKey,
      maxBytes,
      signal: ctx?.signal,
    });
    uploadedKey = downloaded.stored.key;

    if (ctx?.signal.aborted) {
      throw createAbortError("Media URL import aborted.");
    }

    await (ctx
      ? ctx.updateProgress(55, "Validating media stream")
      : prisma.processingJob.update({
          where: { id: processingJobId },
          data: { progress: 55, stageLabel: "Validating media stream" },
        }));

    const directVideoPath = await storage.resolveReadableLocalPath?.(uploadedKey);
    const localVideoPath =
      directVideoPath ??
      (await storage.downloadToLocalFile(
        uploadedKey,
        path.join(workDir, `imported${ext}`)
      ));
    const meta = await probeMediaFile(localVideoPath, {
      signal: ctx?.signal,
      jobId: processingJobId,
    });

    if (meta.durationSec > env.MAX_VIDEO_DURATION_SEC) {
      throw new Error(
        `Video duration (${Math.round(meta.durationSec)}s) exceeds limit (${env.MAX_VIDEO_DURATION_SEC}s).`
      );
    }

    let thumbKey: string | null = null;
    try {
      const thumbLocal = path.join(workDir, "poster.jpg");
      await extractVideoThumbnail(
        localVideoPath,
        Math.min(2, meta.durationSec * 0.1),
        thumbLocal,
        { signal: ctx?.signal, jobId: processingJobId }
      );
      thumbKey = `projects/${projectId}/thumbnails/source.jpg`;
      await storage.putFileFromPath(thumbKey, thumbLocal, "image/jpeg");
    } catch (thumbErr) {
      if (ctx?.signal.aborted || isAbortError(thumbErr)) {
        throw thumbErr;
      }
      thumbKey = null;
    }

    if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
      throw createAbortError("Media URL import aborted before persisting.");
    }

    const transcribeKey = `transcribe:${projectId}:${downloaded.stored.sha256 ?? randomUUID()}`;
    const { transcribeJob } = await prisma.$transaction(async (tx) => {
      if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
        throw createAbortError("Media URL import aborted before persisting.");
      }

      await tx.sourceVideo.create({
        data: {
          projectId,
          originalFilename: downloaded.filename,
          mimeType: downloaded.mimeType,
          fileSizeBytes: BigInt(downloaded.stored.sizeBytes),
          storageKey: downloaded.stored.key,
          storageProvider: storage.providerName,
          sourceType: "remote-url",
          sourceUrl,
          thumbnailKey: thumbKey,
          sha256: downloaded.stored.sha256 ?? null,
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          fps: meta.fps,
          videoCodec: meta.videoCodec,
          audioCodec: meta.audioCodec,
          audioSampleRate: meta.audioSampleRate,
          audioChannels: meta.audioChannels,
        },
      });

      await tx.project.update({
        where: { id: projectId },
        data: {
          status: "TRANSCRIBING",
          ...(thumbKey ? { thumbnailKey: thumbKey } : {}),
        },
      });

      const completed = await tx.processingJob.updateMany({
        where: { id: processingJobId, status: { not: "CANCELLED" } },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          stageLabel: "Complete",
          completedAt: new Date(),
          durationMs: Date.now() - startedAt,
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
          result: {
            storageKey: downloaded.stored.key,
            sizeBytes: downloaded.stored.sizeBytes,
            durationSec: meta.durationSec,
          },
        },
      });
      if (completed.count === 0) {
        throw createAbortError("Media URL import cancelled during completion.");
      }

      const tJob = await tx.processingJob.create({
        data: {
          projectId,
          type: "EXTRACT_AND_TRANSCRIBE",
          status: "QUEUED",
          idempotencyKey: transcribeKey,
          progress: 0,
          stageLabel: "Transcribing",
        },
      });

      return { transcribeJob: tJob };
    });

    await enqueueExtractAndTranscribe({
      processingJobId: transcribeJob.id,
      projectId,
    });

    log.info({
      event: "import_url.succeeded",
      projectId,
      jobId: processingJobId,
      sizeBytes: downloaded.stored.sizeBytes,
    });
  } catch (err) {
    if (uploadedKey) {
      await storage.deleteObject(uploadedKey).catch(() => undefined);
    }

    const latest = await prisma.processingJob.findUnique({
      where: { id: processingJobId },
      select: { status: true, attempts: true, maxAttempts: true },
    });

    if (
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId) ||
      isAbortError(err) ||
      latest?.status === "CANCELLED"
    ) {
      log.info({
        event: "import_url.cancelled",
        projectId,
        jobId: processingJobId,
      });
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "Failed to import source media URL.";
    const willRetry =
      Boolean(ctx) &&
      Boolean(latest && latest.attempts < latest.maxAttempts);

    if (!willRetry) {
      await prisma.$transaction(async (tx) => {
        const failed = await tx.processingJob.updateMany({
          where: { id: processingJobId, status: { not: "CANCELLED" } },
          data: {
            status: "FAILED",
            stageLabel: "Failed",
            errorCode: "IMPORT_URL_FAILED",
            errorMessage: message.slice(0, 1000),
            completedAt: new Date(),
            durationMs: Date.now() - startedAt,
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (failed.count > 0) {
          await tx.project.update({
            where: { id: projectId },
            data: { status: "FAILED" },
          });
        }
      });
    }

    log.error({
      event: "import_url.failed",
      projectId,
      jobId: processingJobId,
      error: message,
      willRetry,
    });
    throw err;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
