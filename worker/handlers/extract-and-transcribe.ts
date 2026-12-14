import os from "os";
import path from "path";
import fsp from "fs/promises";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { extractAudioTrack } from "@/lib/ffmpeg/extract-audio";
import { probeMediaFile } from "@/lib/ffmpeg/probe";
import { extractVideoThumbnail } from "@/lib/ffmpeg/thumbnails";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { getTranscriptProvider } from "@/lib/providers/transcript";
import {
  enqueueAgentPipeline,
  getWorkerHost,
  type ExtractAndTranscribeJobData,
  type JobExecutionContext,
} from "@/lib/queue/queues";
import { getStorageAdapter } from "@/lib/storage";

const log = createServiceLogger("worker-transcribe");

export async function handleExtractAndTranscribe(
  data: ExtractAndTranscribeJobData,
  ctx?: JobExecutionContext
): Promise<void> {
  const { processingJobId, projectId } = data;
  const startedAt = Date.now();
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
    throw createAbortError("Transcription job aborted before start.");
  }

  const payload =
    (dbJob.payload as {
      language?: string | null;
      syncExistingClips?: boolean;
    } | null) ?? null;
  const syncExistingClips = payload?.syncExistingClips === true;

  await prisma.$transaction(async (tx) => {
    const started = await tx.processingJob.updateMany({
      where: { id: processingJobId, status: { not: "CANCELLED" } },
      data: {
        status: "PROCESSING",
        startedAt: dbJob.startedAt ?? new Date(),
        ...(ctx ? {} : { attempts: dbJob.attempts + 1 }),
        progress: 5,
        stageLabel: "Transcribing",
        errorCode: null,
        errorMessage: null,
      },
    });
    if (
      started.count === 0 ||
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId)
    ) {
      throw createAbortError("Transcription job aborted before start.");
    }
    if (!syncExistingClips) {
      await tx.project.update({
        where: { id: projectId },
        data: { status: "TRANSCRIBING" },
      });
    }
  });

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { sourceVideo: true },
  });

  if (!project || !project.sourceVideo) {
    throw new Error("Project source video metadata is missing.");
  }

  const sourceVideo = project.sourceVideo;
  const language = payload?.language ?? project.transcriptionLanguage ?? null;
  const storage = getStorageAdapter();
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-transcribe-"));

  try {
    const ext = path.extname(sourceVideo.originalFilename) || ".mp4";
    const tempVideoPath = path.join(workDir, `source${ext}`);
    const tempAudioPath = path.join(workDir, "extracted.mp3");
    let localAudioPath = tempAudioPath;

    let resolvedDurationSec = sourceVideo.durationSec ?? 0;
    const cachedAudioHead = sourceVideo.extractedAudioKey
      ? await storage.headObject(sourceVideo.extractedAudioKey).catch(() => null)
      : null;

    if (
      cachedAudioHead &&
      cachedAudioHead.sizeBytes > 0 &&
      sourceVideo.extractedAudioKey &&
      resolvedDurationSec > 0
    ) {
      const directAudioPath = await storage.resolveReadableLocalPath?.(
        sourceVideo.extractedAudioKey
      );
      if (directAudioPath) {
        localAudioPath = directAudioPath;
      } else {
        await storage.downloadToLocalFile(
          sourceVideo.extractedAudioKey,
          tempAudioPath
        );
      }
      await (ctx
        ? ctx.updateProgress(45)
        : prisma.processingJob.update({
            where: { id: processingJobId },
            data: { progress: 45 },
          }));
    } else {
      const directVideoPath = await storage.resolveReadableLocalPath?.(
        sourceVideo.storageKey
      );
      const localVideoPath =
        directVideoPath ??
        (await storage.downloadToLocalFile(
          sourceVideo.storageKey,
          tempVideoPath
        ));
      if (ctx?.signal.aborted) {
        throw createAbortError("Transcription job aborted.");
      }

      await (ctx
        ? ctx.updateProgress(20)
        : prisma.processingJob.update({
            where: { id: processingJobId },
            data: { progress: 20 },
          }));

      const meta = await probeMediaFile(localVideoPath, {
        signal: ctx?.signal,
        jobId: processingJobId,
      });
      const maxDurationSec = getEnv().MAX_VIDEO_DURATION_SEC;
      if (meta.durationSec > maxDurationSec) {
        throw new Error(
          `Source video duration (${Math.round(meta.durationSec)}s) exceeds maximum allowed duration (${maxDurationSec}s).`
        );
      }
      resolvedDurationSec = meta.durationSec;

      let sourceThumbKey = sourceVideo.thumbnailKey;
      if (!sourceThumbKey) {
        try {
          const localThumb = path.join(workDir, "poster.jpg");
          await extractVideoThumbnail(
            localVideoPath,
            Math.min(2, meta.durationSec * 0.1),
            localThumb,
            { signal: ctx?.signal, jobId: processingJobId }
          );
          sourceThumbKey = `projects/${projectId}/thumbnails/source.jpg`;
          await storage.putFileFromPath(sourceThumbKey, localThumb, "image/jpeg");
        } catch (thumbErr) {
          if (ctx?.signal.aborted || isAbortError(thumbErr)) {
            throw thumbErr;
          }
          sourceThumbKey = null;
        }
      }

      await prisma.sourceVideo.update({
        where: { id: sourceVideo.id },
        data: {
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          fps: meta.fps,
          videoCodec: meta.videoCodec,
          audioCodec: meta.audioCodec,
          audioSampleRate: meta.audioSampleRate,
          audioChannels: meta.audioChannels,
          ...(sourceThumbKey ? { thumbnailKey: sourceThumbKey } : {}),
        },
      });
      if (sourceThumbKey && !project.thumbnailKey) {
        await prisma.project.update({
          where: { id: projectId },
          data: { thumbnailKey: sourceThumbKey },
        });
      }

      await extractAudioTrack(localVideoPath, localAudioPath, meta, {
        signal: ctx?.signal,
        jobId: processingJobId,
      });
      await (ctx
        ? ctx.updateProgress(45)
        : prisma.processingJob.update({
            where: { id: processingJobId },
            data: { progress: 45 },
          }));

      const audioStorageKey = `projects/${projectId}/audio/${sourceVideo.id}.mp3`;
      await storage.putFileFromPath(audioStorageKey, localAudioPath, "audio/mpeg");
      await prisma.sourceVideo.update({
        where: { id: sourceVideo.id },
        data: { extractedAudioKey: audioStorageKey },
      });
    }

    if (ctx?.signal.aborted) {
      throw createAbortError("Transcription job aborted before ASR.");
    }

    let sidecarSubtitles: { content: string; format: "srt" | "vtt" } | null = null;
    if (sourceVideo.sidecarSubtitleKey) {
      const buf = await storage.getObjectBuffer(sourceVideo.sidecarSubtitleKey);
      const format = sourceVideo.sidecarSubtitleKey.endsWith(".vtt") ? "vtt" : "srt";
      sidecarSubtitles = { content: buf.toString("utf8"), format };
    }

    const transcriptProvider = await getTranscriptProvider();
    const transcriptResult = await transcriptProvider.transcribe({
      audioFilePath: localAudioPath,
      durationSec: resolvedDurationSec,
      mimeType: "audio/mp3",
      language,
      sidecarSubtitles,
      signal: ctx?.signal,
      jobId: processingJobId,
    });

    if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
      throw createAbortError("Transcription job aborted after ASR.");
    }

    await (ctx
      ? ctx.updateProgress(85)
      : prisma.processingJob.update({
          where: { id: processingJobId },
          data: { progress: 85 },
        }));

    await prisma.$transaction(async (tx) => {
      if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
        throw createAbortError("Transcription job aborted before committing.");
      }

      await tx.transcriptSegment.deleteMany({ where: { projectId } });
      if (transcriptResult.segments.length > 0) {
        await tx.transcriptSegment.createMany({
          data: transcriptResult.segments.map((seg, idx) => ({
            projectId,
            segmentIndex: idx,
            startSec: seg.startSec,
            endSec: seg.endSec,
            text: seg.text,
            speaker: seg.speaker ?? null,
            confidence: seg.confidence ?? null,
            wordsJson: seg.words ? JSON.parse(JSON.stringify(seg.words)) : undefined,
            provider: transcriptResult.provider,
          })),
        });
      }

      if (syncExistingClips) {
        const existingCandidates = await tx.clipCandidate.findMany({
          where: { projectId },
          include: { edit: true },
        });
        for (const cand of existingCandidates) {
          const s = cand.edit?.startSec ?? cand.startSec;
          const e = cand.edit?.endSec ?? cand.endSec;
          const cues = transcriptResult.segments
            .filter((seg) => seg.endSec > s && seg.startSec < e)
            .map((seg, idx) => ({
              id: `cue-${idx + 1}`,
              startSec: Number(Math.max(s, seg.startSec).toFixed(2)),
              endSec: Number(Math.min(e, seg.endSec).toFixed(2)),
              text: seg.text,
            }));
          if (cues.length > 0 && cand.edit) {
            await tx.clipEdit.update({
              where: { id: cand.edit.id },
              data: { captionSegmentsJson: cues },
            });
          }
        }
      }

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
            provider: transcriptResult.provider,
            language: transcriptResult.language ?? language,
            segmentCount: transcriptResult.segments.length,
            durationSec: resolvedDurationSec,
          },
        },
      });
      if (completed.count === 0) {
        throw createAbortError("Transcription job cancelled during completion.");
      }
    });

    if (syncExistingClips) {
      log.info({
        event: "transcribe.resync_succeeded",
        projectId,
        jobId: processingJobId,
        segmentCount: transcriptResult.segments.length,
        provider: transcriptResult.provider,
      });
      return;
    }

    if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
      return;
    }

    // Chain automatically to multi-agent ClipForge Studio workflow
    const pipelineKey = `agent-pipeline:${projectId}:${sourceVideo.id}:initial`;
    let pipelineJob = await prisma.processingJob.findUnique({
      where: { idempotencyKey: pipelineKey },
    });

    if (!pipelineJob) {
      const createdPipeline = await prisma.$transaction(async (tx) => {
        await tx.project.update({
          where: { id: projectId },
          data: { status: "PLANNING" },
        });

        const workflowRun = await tx.agentWorkflowRun.create({
          data: {
            projectId,
            status: "QUEUED",
            providerName: getEnv().AGENT_PROVIDER,
            providerMode: "Initializing studio agents",
            editingInstructions: project.editingInstructions,
            currentStage: "Queued for Project Director",
          },
        });

        const pJob = await tx.processingJob.create({
          data: {
            projectId,
            type: "RUN_AGENT_PIPELINE",
            status: "QUEUED",
            idempotencyKey: pipelineKey,
            progress: 0,
            stageLabel: "Running AI studio agents",
            payload: { workflowRunId: workflowRun.id },
          },
        });

        return { workflowRun, pJob };
      });

      pipelineJob = createdPipeline.pJob;
      await enqueueAgentPipeline({
        processingJobId: pipelineJob.id,
        projectId,
        workflowRunId: createdPipeline.workflowRun.id,
      });
    }

    log.info({
      event: "transcribe.succeeded",
      projectId,
      jobId: processingJobId,
      segmentCount: transcriptResult.segments.length,
      provider: transcriptResult.provider,
    });
  } catch (err) {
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
        event: "transcribe.cancelled",
        projectId,
        jobId: processingJobId,
      });
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "Audio extraction or transcription failed.";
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
            errorCode: "TRANSCRIBE_FAILED",
            errorMessage: message.slice(0, 1000),
            completedAt: new Date(),
            durationMs: Date.now() - startedAt,
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (failed.count > 0 && !syncExistingClips) {
          await tx.project.update({
            where: { id: projectId },
            data: { status: "FAILED" },
          });
        }
      });
    }

    log.error({
      event: "transcribe.failed",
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
