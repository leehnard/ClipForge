import os from "os";
import path from "path";
import fsp from "fs/promises";
import type { Prisma } from "@prisma/client";
import {
  runPostRenderQc,
  runPreRenderQc,
} from "@/lib/agents/specialists/quality-control-agent";
import { prisma } from "@/lib/db";
import { renderVerticalClip } from "@/lib/ffmpeg/render-clip";
import { extractVideoThumbnail } from "@/lib/ffmpeg/thumbnails";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { isPlaceholderTranscriptSegments } from "@/lib/providers/transcript/status";
import {
  getWorkerHost,
  type JobExecutionContext,
  type RenderClipJobData,
} from "@/lib/queue/queues";
import {
  parseCaptionSegmentsJson,
  parseRenderSettingsJson,
} from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  type AspectRatio,
} from "@/lib/validation/clip";

const log = createServiceLogger("worker-render");

function normalizeAspectRatio(raw?: string | null): AspectRatio {
  if (raw && (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(raw)) {
    return raw as AspectRatio;
  }
  return "9:16";
}

function parseSegmentWordsJson(
  raw: unknown
): Array<{ word: string; startSec: number; endSec: number }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const words: Array<{ word: string; startSec: number; endSec: number }> = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      "startSec" in item &&
      "endSec" in item &&
      typeof item.startSec === "number" &&
      typeof item.endSec === "number"
    ) {
      const label =
        "word" in item && typeof item.word === "string"
          ? item.word
          : "text" in item && typeof item.text === "string"
            ? item.text
            : "";
      if (label.trim()) {
        words.push({
          word: label.trim(),
          startSec: item.startSec,
          endSec: item.endSec,
        });
      }
    }
  }
  return words.length > 0 ? words : undefined;
}

export async function handleRenderClip(
  data: RenderClipJobData,
  ctx?: JobExecutionContext
): Promise<void> {
  const { processingJobId, projectId, candidateId, clipEditId, renderOutputId } =
    data;
  const startedAt = Date.now();
  const host = getWorkerHost();

  const [dbJob, existingRender] = await Promise.all([
    prisma.processingJob.findUnique({ where: { id: processingJobId } }),
    prisma.renderOutput.findUnique({ where: { id: renderOutputId } }),
  ]);

  if (!dbJob || !existingRender) {
    throw new Error(`Render metadata missing for job ${processingJobId}.`);
  }
  if (dbJob.status === "CANCELLED") {
    return;
  }
  if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
    throw createAbortError("Render job aborted before start.");
  }

  const storage = getStorageAdapter();

  // Idempotent guard: if output already exists cleanly in storage, mark succeeded without re-encoding
  if (
    existingRender.status === "SUCCEEDED" &&
    existingRender.storageKey &&
    existingRender.qcStatus === "PASSED"
  ) {
    const head = await storage.headObject(existingRender.storageKey);
    if (head) {
      if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
        throw createAbortError("Render job aborted before idempotent completion.");
      }
      const completed = await prisma.processingJob.updateMany({
        where: { id: processingJobId, status: { not: "CANCELLED" } },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          stageLabel: "Complete",
          completedAt: new Date(),
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
      if (completed.count === 0) {
        throw createAbortError("Render job cancelled during completion.");
      }
      return;
    }
  }

  await prisma.$transaction(async (tx) => {
    const started = await tx.processingJob.updateMany({
      where: { id: processingJobId, status: { not: "CANCELLED" } },
      data: {
        status: "PROCESSING",
        startedAt: dbJob.startedAt ?? new Date(),
        ...(ctx ? {} : { attempts: dbJob.attempts + 1 }),
        progress: 5,
        stageLabel: "Pre-render Quality Control",
        errorCode: null,
        errorMessage: null,
      },
    });
    if (
      started.count === 0 ||
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId)
    ) {
      throw createAbortError("Render job aborted before start.");
    }
    await tx.renderOutput.update({
      where: { id: renderOutputId },
      data: {
        status: "PROCESSING",
        qcStatus: "PENDING",
        errorCode: null,
        errorMessage: null,
      },
    });
  });

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-render-"));

  try {
    const [project, clipEdit, transcriptSegments] = await Promise.all([
      prisma.project.findUnique({
        where: { id: projectId },
        include: { sourceVideo: true },
      }),
      prisma.clipEdit.findUnique({ where: { id: clipEditId } }),
      prisma.transcriptSegment.findMany({
        where: { projectId },
        orderBy: { segmentIndex: "asc" },
      }),
    ]);

    if (!project || !project.sourceVideo) {
      throw new Error("Project source video could not be located.");
    }
    if (!clipEdit) {
      throw new Error("Clip edit settings could not be located.");
    }

    const aspectRatio = normalizeAspectRatio(clipEdit.aspectRatio);
    const renderSettings = parseRenderSettingsJson(clipEdit.renderSettingsJson);
    const savedCaptions = parseCaptionSegmentsJson(clipEdit.captionSegmentsJson);
    const captionSegments = (
      savedCaptions.length > 0
        ? savedCaptions
        : transcriptSegments
            .filter(
              (s) => s.endSec > clipEdit.startSec && s.startSec < clipEdit.endSec
            )
            .map((s, idx) => ({
              id: `cue-${idx + 1}`,
              startSec: s.startSec,
              endSec: s.endSec,
              text: s.text,
            }))
    ).map((cue) => {
      const normCue = cue.text.trim().toLowerCase().replace(/\s+/g, " ");
      const matchedSeg = transcriptSegments.find((ts) => {
        if (ts.endSec <= cue.startSec || ts.startSec >= cue.endSec || !ts.wordsJson) {
          return false;
        }
        const normSeg = ts.text.trim().toLowerCase().replace(/\s+/g, " ");
        return normSeg === normCue || normSeg.includes(normCue);
      });
      return {
        startSec: cue.startSec,
        endSec: cue.endSec,
        text: cue.text,
        wordTimings: matchedSeg
          ? parseSegmentWordsJson(matchedSeg.wordsJson)
          : undefined,
      };
    });

    const isPlaceholderTranscript =
      savedCaptions.length === 0 &&
      isPlaceholderTranscriptSegments(transcriptSegments);

    // Pre-Render Quality Control gate
    const preQc = await runPreRenderQc({
      plan: {
        clipId: candidateId,
        titleText: clipEdit.titleText,
        startSec: clipEdit.startSec,
        endSec: clipEdit.endSec,
        aspectRatio,
        cropMode: clipEdit.cropMode,
        customCropX: clipEdit.customCropX,
        customCropY: clipEdit.customCropY,
        customCropWidth: clipEdit.customCropWidth,
        customCropHeight: clipEdit.customCropHeight,
        captionStyle: clipEdit.captionTheme,
        captionPosition: renderSettings.captionPosition,
        captionPrimaryColor: renderSettings.captionPrimaryColor,
        captionHighlightColor: renderSettings.captionHighlightColor,
        emphasisWords: renderSettings.emphasisWords,
        normalizeAudio: clipEdit.normalizeAudio,
        transitionIn: renderSettings.transitionIn,
        transitionOut: renderSettings.transitionOut,
        transitionDurationSec: renderSettings.transitionDurationSec,
        targetPlatform: project.targetPlatform,
        renderSettings: { ...DEFAULT_RENDER_SETTINGS, ...renderSettings },
      },
      sourceStorageKey: project.sourceVideo.storageKey,
      sourceDurationSec: project.sourceVideo.durationSec ?? clipEdit.endSec,
      captionCues: captionSegments.map((c, idx) => ({
        id: `cue-${idx + 1}`,
        startSec: c.startSec,
        endSec: c.endSec,
        text: c.text,
      })),
      storage,
      isPlaceholderTranscript:
        isPlaceholderTranscript ||
        isPlaceholderTranscriptSegments(
          captionSegments.map((c) => ({ provider: null, text: c.text }))
        ),
    });

    if (!preQc.passed) {
      throw new Error(`Pre-render Quality Control failed: ${preQc.summary}`);
    }

    if (ctx?.signal.aborted) {
      throw createAbortError("Render job aborted before FFmpeg launch.");
    }

    await (ctx
      ? ctx.updateProgress(10, "Rendering via FFmpeg")
      : prisma.processingJob.update({
          where: { id: processingJobId },
          data: { progress: 10, stageLabel: "Rendering via FFmpeg" },
        }));

    const ext = path.extname(project.sourceVideo.originalFilename) || ".mp4";
    const tempSourcePath = path.join(workDir, `source${ext}`);
    const localOutputPath = path.join(workDir, `render-${renderOutputId}.mp4`);

    const directSourcePath = await storage.resolveReadableLocalPath?.(
      project.sourceVideo.storageKey
    );
    const localSourcePath =
      directSourcePath ??
      (await storage.downloadToLocalFile(
        project.sourceVideo.storageKey,
        tempSourcePath
      ));

    let localMusicPath: string | null = null;
    if (renderSettings.backgroundMusicKey) {
      try {
        const directMusicPath = await storage.resolveReadableLocalPath?.(
          renderSettings.backgroundMusicKey
        );
        if (directMusicPath) {
          localMusicPath = directMusicPath;
        } else {
          const musicExt = path.extname(renderSettings.backgroundMusicKey) || ".mp3";
          localMusicPath = path.join(workDir, `music${musicExt}`);
          await storage.downloadToLocalFile(renderSettings.backgroundMusicKey, localMusicPath);
        }
      } catch {
        localMusicPath = null;
      }
    }

    const customDimensions =
      aspectRatio === "custom"
        ? {
            width: renderSettings.customAspectWidth ?? 1080,
            height: renderSettings.customAspectHeight ?? 1920,
          }
        : null;

    let lastDbPct = 10;
    const renderResult = await renderVerticalClip({
      sourcePath: localSourcePath,
      outputPath: localOutputPath,
      workDir,
      startSec: clipEdit.startSec,
      endSec: clipEdit.endSec,
      captionTheme: clipEdit.captionTheme,
      cropMode: clipEdit.cropMode,
      aspectRatio,
      customDimensions,
      customCrop:
        clipEdit.cropMode === "CUSTOM" &&
        clipEdit.customCropX !== null &&
        clipEdit.customCropY !== null &&
        clipEdit.customCropWidth !== null &&
        clipEdit.customCropHeight !== null
          ? {
              x: clipEdit.customCropX,
              y: clipEdit.customCropY,
              width: clipEdit.customCropWidth,
              height: clipEdit.customCropHeight,
            }
          : null,
      cropZoom: renderSettings.cropZoom,
      cropPanX: renderSettings.cropPanX,
      cropPanY: renderSettings.cropPanY,
      layoutMode: renderSettings.layoutMode ?? "single",
      streamLayout: renderSettings.streamLayout ?? null,
      normalizeAudio: clipEdit.normalizeAudio,
      captionSegments,
      captionOptions: {
        position: renderSettings.captionPosition,
        primaryColorHex: renderSettings.captionPrimaryColor,
        highlightColorHex: renderSettings.captionHighlightColor,
        emphasisWords: renderSettings.emphasisWords,
        layoutMode: renderSettings.layoutMode ?? "single",
        splitRatio: renderSettings.streamLayout?.splitRatio ?? 0.35,
        fontScale: renderSettings.captionFontScale,
        outlineWidth: renderSettings.captionOutlineWidth,
        burstMode: renderSettings.captionBurstMode,
        alternateColors: renderSettings.captionAlternateColors,
        safeAreaInsetPct: renderSettings.captionSafeAreaInsetPct,
        watermarkText: renderSettings.watermarkText,
        watermarkPosition: renderSettings.watermarkPosition,
        watermarkOpacity: renderSettings.watermarkOpacity,
        showBackground: renderSettings.showCaptionBackground,
        backgroundColorHex: renderSettings.captionBackgroundColor,
        backgroundOpacity: renderSettings.captionBackgroundOpacity,
        backgroundPadding: renderSettings.captionBackgroundPadding,
        fontFamily: renderSettings.captionFontFamily,
        fontWeight: renderSettings.captionFontWeight,
        outlineColorHex: renderSettings.captionOutlineColor,
        shadowDepth: renderSettings.captionShadowDepth,
        animationStyle: renderSettings.captionAnimation,
      },
      transitionIn: renderSettings.transitionIn,
      transitionOut: renderSettings.transitionOut,
      transitionDurationSec: renderSettings.transitionDurationSec,
      transitionStyle: renderSettings.transitionStyle,
      subjectEmphasis: renderSettings.subjectEmphasis,
      punchZoomEnabled: renderSettings.punchZoomEnabled,
      punchZoomIntensity: renderSettings.punchZoomIntensity,
      cameraMotion: renderSettings.cameraMotion,
      playbackSpeed: renderSettings.playbackSpeed,
      colorGradePreset: renderSettings.colorGradePreset,
      brightness: renderSettings.brightness,
      contrast: renderSettings.contrast,
      saturation: renderSettings.saturation,
      vignetteStrength: renderSettings.vignetteStrength,
      filmGrainStrength: renderSettings.filmGrainStrength,
      motionBlurEnabled: renderSettings.motionBlurEnabled,
      impactFlashEnabled: renderSettings.impactFlashEnabled,
      beatTimestampsSec: renderSettings.beatTimestampsSec,
      noiseReduction: renderSettings.noiseReduction,
      voiceEnhancement: renderSettings.voiceEnhancement,
      audioFadeInSec: renderSettings.audioFadeInSec,
      audioFadeOutSec: renderSettings.audioFadeOutSec,
      backgroundMusicPath: localMusicPath,
      musicVolume: renderSettings.musicVolume,
      musicDucking: renderSettings.musicDucking,
      seamAccentColor: renderSettings.seamAccentColor,
      outputFps: renderSettings.outputFps === 60 ? 60 : 30,
      clipTitle: clipEdit.titleText,
      signal: ctx?.signal,
      jobId: processingJobId,
      onProgress: (pct) => {
        const mapped = Math.min(92, Math.max(12, Math.round(pct * 0.85)));
        if (mapped >= lastDbPct + 8) {
          lastDbPct = mapped;
          if (ctx) {
            void ctx.updateProgress(mapped).catch(() => undefined);
          } else {
            void prisma.processingJob
              .update({
                where: { id: processingJobId },
                data: { progress: mapped },
              })
              .catch(() => undefined);
          }
        }
      },
    });

    if (ctx?.signal.aborted) {
      throw createAbortError("Render job aborted before post-render QC.");
    }

    await (ctx
      ? ctx.updateProgress(94, "Post-render Quality Control")
      : prisma.processingJob.update({
          where: { id: processingJobId },
          data: { progress: 94, stageLabel: "Post-render Quality Control" },
        }));

    const outputKey = `renders/${projectId}/${renderOutputId}.mp4`;
    const subtitleKey = `renders/${projectId}/${renderOutputId}.ass`;
    const thumbKey = `renders/${projectId}/${renderOutputId}.jpg`;
    const localThumbPath = path.join(workDir, `thumb-${renderOutputId}.jpg`);

    let hasThumb = false;
    try {
      await extractVideoThumbnail(
        renderResult.outputPath,
        Math.min(1.5, renderResult.metadata.durationSec * 0.25),
        localThumbPath,
        { signal: ctx?.signal, jobId: processingJobId }
      );
      hasThumb = true;
    } catch (thumbErr) {
      if (ctx?.signal.aborted || isAbortError(thumbErr)) {
        throw thumbErr;
      }
      hasThumb = false;
    }

    await Promise.all([
      storage.putFileFromPath(outputKey, renderResult.outputPath, "video/mp4"),
      storage.putObject(
        subtitleKey,
        renderResult.assContent,
        "text/plain; charset=utf-8"
      ),
      hasThumb
        ? storage.putFileFromPath(thumbKey, localThumbPath, "image/jpeg")
        : Promise.resolve(),
    ]);

    // Post-Render Quality Control gate — NEVER mark SUCCEEDED if QC fails
    const postQc = await runPostRenderQc({
      renderedFilePath: renderResult.outputPath,
      subtitleStorageKey: captionSegments.length > 0 ? subtitleKey : null,
      expectedAspectRatio: aspectRatio,
      expectedCustomDimensions: customDimensions,
      playbackSpeed: renderSettings.playbackSpeed,
      expectedDurationSec: clipEdit.endSec - clipEdit.startSec,
      expectedHasCaptions: captionSegments.length > 0,
      isPlaceholderTranscript:
        isPlaceholderTranscript ||
        isPlaceholderTranscriptSegments(
          captionSegments.map((c) => ({ provider: null, text: c.text }))
        ),
      storage,
      signal: ctx?.signal,
      jobId: processingJobId,
    });

    if (!postQc.passed) {
      await prisma.renderOutput.update({
        where: { id: renderOutputId },
        data: {
          qcStatus: "FAILED",
          qcReportJson: JSON.parse(JSON.stringify(postQc)) as Prisma.InputJsonValue,
        },
      });
      throw new Error(postQc.summary);
    }

    const totalMs = Date.now() - startedAt;

    if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
      throw createAbortError("Render job aborted before persisting.");
    }

    await prisma.$transaction(async (tx) => {
      if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
        throw createAbortError("Render job aborted before committing.");
      }

      const completed = await tx.processingJob.updateMany({
        where: { id: processingJobId, status: { not: "CANCELLED" } },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          stageLabel: "Complete",
          completedAt: new Date(),
          durationMs: totalMs,
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
          result: {
            storageKey: outputKey,
            aspectRatio,
            width: renderResult.metadata.width,
            height: renderResult.metadata.height,
            durationSec: renderResult.metadata.durationSec,
            fileSizeBytes: renderResult.fileSizeBytes,
            qcStatus: "PASSED",
            videoEncoder: renderResult.videoEncoderUsed,
            usedHardwareFallback: renderResult.usedHardwareFallback,
          },
        },
      });
      if (completed.count === 0) {
        throw createAbortError("Render job cancelled during completion.");
      }

      await tx.renderOutput.update({
        where: { id: renderOutputId },
        data: {
          status: "SUCCEEDED",
          title: clipEdit.titleText,
          aspectRatio,
          storageKey: outputKey,
          storageProvider: storage.providerName,
          subtitleStorageKey: subtitleKey,
          thumbnailKey: hasThumb ? thumbKey : null,
          fileSizeBytes: BigInt(renderResult.fileSizeBytes),
          durationSec: renderResult.metadata.durationSec,
          width: renderResult.metadata.width,
          height: renderResult.metadata.height,
          videoCodec: renderResult.metadata.videoCodec,
          audioCodec: renderResult.metadata.audioCodec,
          qcStatus: "PASSED",
          qcReportJson: JSON.parse(JSON.stringify(postQc)) as Prisma.InputJsonValue,
          renderDurationMs: totalMs,
          errorCode: null,
          errorMessage: null,
        },
      });

      await tx.clipCandidate.update({
        where: { id: candidateId },
        data: {
          status: "RENDERED",
          qcStatus: "PASSED",
          qcNotesJson: JSON.parse(JSON.stringify(postQc)) as Prisma.InputJsonValue,
        },
      });

      await tx.project.update({
        where: { id: projectId },
        data: { status: "COMPLETE" },
      });

      const latestRun = await tx.agentWorkflowRun.findFirst({
        where: { projectId },
        orderBy: { createdAt: "desc" },
      });
      if (latestRun) {
        await tx.agentWorkflowRun.update({
          where: { id: latestRun.id },
          data: {
            status: "COMPLETED",
            currentStage: "Rendered & verified by Quality Control",
          },
        });
        await tx.agentTask.updateMany({
          where: { workflowRunId: latestRun.id, agentRole: "QUALITY_CONTROL" },
          data: {
            status: "COMPLETED",
            latestActivity: postQc.summary,
            outputJson: JSON.parse(JSON.stringify(postQc)) as Prisma.InputJsonValue,
          },
        });
        await tx.agentTask.updateMany({
          where: {
            workflowRunId: latestRun.id,
            agentRole: "PROJECT_DIRECTOR",
            status: "WAITING_FOR_APPROVAL",
          },
          data: {
            status: "COMPLETED",
            latestActivity: "Clip approved, rendered, and verified by Quality Control.",
          },
        });
      }
    });

    log.info({
      event: "render.succeeded",
      projectId,
      candidateId,
      renderOutputId,
      jobId: processingJobId,
      aspectRatio,
      durationMs: totalMs,
      fileSizeBytes: renderResult.fileSizeBytes,
      videoEncoder: renderResult.videoEncoderUsed,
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
        event: "render.cancelled",
        projectId,
        candidateId,
        renderOutputId,
        jobId: processingJobId,
      });
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "FFmpeg clip rendering failed.";
    const willRetry =
      Boolean(ctx) &&
      Boolean(latest && latest.attempts < latest.maxAttempts);

    if (!willRetry) {
      let markedFailed = false;
      await prisma.$transaction(async (tx) => {
        const failed = await tx.processingJob.updateMany({
          where: { id: processingJobId, status: { not: "CANCELLED" } },
          data: {
            status: "FAILED",
            stageLabel: "Failed",
            errorCode: message.includes("Quality Control")
              ? "QC_FAILED"
              : "RENDER_FAILED",
            errorMessage: message.slice(0, 1000),
            completedAt: new Date(),
            durationMs: Date.now() - startedAt,
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (failed.count > 0) {
          markedFailed = true;
          await tx.renderOutput.update({
            where: { id: renderOutputId },
            data: {
              status: "FAILED",
              qcStatus: message.includes("Quality Control") ? "FAILED" : "ERROR",
              errorCode: message.includes("Quality Control")
                ? "QC_FAILED"
                : "RENDER_FAILED",
              errorMessage: message.slice(0, 1000),
            },
          });
        }
      });

      if (markedFailed) {
        const [activeRenders, succeededRenders] = await Promise.all([
          prisma.renderOutput.count({
            where: { projectId, status: { in: ["QUEUED", "PROCESSING"] } },
          }),
          prisma.renderOutput.count({
            where: { projectId, status: "SUCCEEDED" },
          }),
        ]);
        if (activeRenders === 0) {
          await prisma.project.update({
            where: { id: projectId },
            data: { status: succeededRenders > 0 ? "COMPLETE" : "READY_FOR_REVIEW" },
          });
        }
      }
    }

    log.error({
      event: "render.failed",
      projectId,
      candidateId,
      renderOutputId,
      jobId: processingJobId,
      error: message,
      willRetry,
    });
    throw err;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
