import fsp from "fs/promises";
import path from "path";
import type { CaptionTheme, CropMode } from "@prisma/client";
import {
  buildCaptionCues,
  generateAssSubtitle,
  type AssGenerationOptions,
  type SourceCaptionInput,
} from "@/lib/captions/ass-generator";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { getRuntimeSettings } from "@/lib/settings/store";
import type { VideoEncoderMode } from "@/lib/settings/types";
import type {
  AspectRatio,
  CameraMotionPreset,
  ColorGradePreset,
  LayoutMode,
  StreamLayoutConfig,
  SubjectEmphasisMode,
  TransitionStyle,
} from "@/lib/validation/clip";
import { resolveFfmpegPath, runSpawnedProcess } from "./binaries";
import {
  appendTransitionAndSpeedFilters,
  buildBlurBackdropFilterComplex,
  buildCameraMotionFilter,
  buildStreamSplitFilterComplex,
  buildSubjectFocusFilterComplex,
  buildVisualEffectsChain,
  computeCropRect,
  resolveAspectRatioDimensions,
  type CustomCropRect,
} from "./crop";
import {
  getEncoderCapabilities,
  getVideoEncoderArgs,
  selectVideoEncoder,
  type ResolvedVideoEncoder,
} from "./encoders";
import { probeMediaFile, type MediaMetadata } from "./probe";

const log = createServiceLogger("ffmpeg-render");

export interface RenderVerticalClipInput {
  sourcePath: string;
  outputPath: string;
  workDir: string;
  startSec: number;
  endSec: number;
  captionTheme: CaptionTheme;
  cropMode: CropMode;
  aspectRatio?: AspectRatio;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  customCrop?: CustomCropRect | null;
  cropZoom?: number;
  cropPanX?: number;
  cropPanY?: number;
  layoutMode?: LayoutMode;
  streamLayout?: StreamLayoutConfig | null;
  normalizeAudio: boolean;
  captionSegments: SourceCaptionInput[];
  captionOptions?: Omit<AssGenerationOptions, "playResX" | "playResY">;
  transitionIn?: "none" | "fade";
  transitionOut?: "none" | "fade";
  transitionDurationSec?: number;
  transitionStyle?: TransitionStyle;
  subjectEmphasis?: SubjectEmphasisMode;
  punchZoomEnabled?: boolean;
  punchZoomIntensity?: number;
  cameraMotion?: CameraMotionPreset;
  playbackSpeed?: number;
  colorGradePreset?: ColorGradePreset;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  vignetteStrength?: number;
  filmGrainStrength?: number;
  motionBlurEnabled?: boolean;
  impactFlashEnabled?: boolean;
  beatTimestampsSec?: number[];
  noiseReduction?: boolean;
  voiceEnhancement?: boolean;
  audioFadeInSec?: number;
  audioFadeOutSec?: number;
  backgroundMusicPath?: string | null;
  musicVolume?: number;
  musicDucking?: boolean;
  seamAccentColor?: string;
  outputFps?: 30 | 60;
  clipTitle?: string;
  videoEncoder?: VideoEncoderMode;
  signal?: AbortSignal;
  jobId?: string;
  onProgress?: (percent: number) => void;
}

export interface RenderVerticalClipResult {
  outputPath: string;
  assFilePath: string;
  assContent: string;
  metadata: MediaMetadata;
  fileSizeBytes: number;
  renderDurationMs: number;
  videoEncoderUsed: ResolvedVideoEncoder;
  usedHardwareFallback: boolean;
}

export async function renderVerticalClip(
  input: RenderVerticalClipInput
): Promise<RenderVerticalClipResult> {
  const startedAt = Date.now();
  const durationSec = Number((input.endSec - input.startSec).toFixed(3));
  if (durationSec <= 0.5) {
    throw new Error("Clip duration must be greater than 0.5 seconds.");
  }

  if (input.signal?.aborted) {
    throw createAbortError("Clip render aborted before start.");
  }

  await fsp.mkdir(input.workDir, { recursive: true });
  await fsp.mkdir(path.dirname(input.outputPath), { recursive: true });

  const sourceMeta = await probeMediaFile(input.sourcePath, {
    signal: input.signal,
    jobId: input.jobId,
  });
  const layoutMode: LayoutMode =
    input.layoutMode === "stream_split" && !input.streamLayout
      ? "single"
      : input.layoutMode ?? "single";
  const outputFps: 30 | 60 = input.outputFps === 60 ? 60 : 30;
  const playbackSpeed = Math.max(0.5, Math.min(2, input.playbackSpeed ?? 1));
  const outDurationSec = Number((durationSec / playbackSpeed).toFixed(3));
  const dims = resolveAspectRatioDimensions(
    input.aspectRatio,
    input.customDimensions
  );
  const singleCrop =
    layoutMode === "single"
      ? computeCropRect({
          srcWidth: sourceMeta.width,
          srcHeight: sourceMeta.height,
          cropMode: input.cropMode,
          aspectRatio: input.aspectRatio,
          customCrop: input.customCrop,
          customDimensions: input.customDimensions,
          cropZoom: input.cropZoom,
          cropPanX: input.cropPanX,
          cropPanY: input.cropPanY,
        })
      : null;

  const targetWidth = singleCrop?.targetWidth ?? dims.width;
  const targetHeight = singleCrop?.targetHeight ?? dims.height;

  const cues = buildCaptionCues(
    input.captionSegments,
    input.startSec,
    input.endSec,
    input.captionTheme
  );
  const assContent = generateAssSubtitle(
    cues,
    input.captionTheme,
    input.clipTitle ?? "ClipForge Clip",
    {
      ...input.captionOptions,
      layoutMode,
      splitRatio: input.streamLayout?.splitRatio ?? 0.35,
      clipDurationSec: durationSec,
      playbackSpeed,
      playResX: targetWidth,
      playResY: targetHeight,
    }
  );

  // Use a simple relative filename in cwd=workDir so Windows colons/backslashes never break FFmpeg's ass= filter
  const assFilename = "captions.ass";
  const assFilePath = path.join(input.workDir, assFilename);
  await fsp.writeFile(assFilePath, assContent, "utf8");
  const hasAssOverlay =
    cues.length > 0 || Boolean((input.captionOptions?.watermarkText ?? "").trim());

  const fadeDur = Math.min(
    1.0,
    Math.max(0.1, input.transitionDurationSec ?? 0.25),
    outDurationSec / 3
  );

  const audioFilters: string[] = [];
  if (sourceMeta.hasAudio) {
    if (input.noiseReduction) {
      audioFilters.push("afftdn=nf=-25");
    }
    if (input.voiceEnhancement) {
      audioFilters.push(
        "highpass=f=85",
        "equalizer=f=3000:t=q:w=1.2:g=3",
        "acompressor=threshold=-18dB:ratio=3:attack=10:release=120"
      );
    }
    if (input.normalizeAudio) {
      audioFilters.push("loudnorm=I=-16:TP=-1.5:LRA=11");
    }
    if (Math.abs(playbackSpeed - 1) > 0.005) {
      audioFilters.push(`atempo=${playbackSpeed.toFixed(4)}`);
    }
    const fadeInDur = Math.max(
      0,
      Math.min(outDurationSec / 2, input.audioFadeInSec ?? (input.transitionIn === "fade" ? fadeDur : 0))
    );
    const fadeOutDur = Math.max(
      0,
      Math.min(outDurationSec / 2, input.audioFadeOutSec ?? (input.transitionOut === "fade" ? fadeDur : 0))
    );
    if (fadeInDur >= 0.05) {
      audioFilters.push(`afade=t=in:st=0:d=${fadeInDur.toFixed(2)}`);
    }
    if (fadeOutDur >= 0.05 && outDurationSec > fadeOutDur + 0.05) {
      const outStart = Math.max(0, outDurationSec - fadeOutDur);
      audioFilters.push(
        `afade=t=out:st=${outStart.toFixed(2)}:d=${fadeOutDur.toFixed(2)}`
      );
    }
  }

  const hasMusicTrack = Boolean(input.backgroundMusicPath);
  const ffmpegBin = resolveFfmpegPath();
  const args: string[] = [
    "-y",
    "-ss",
    input.startSec.toFixed(3),
    "-i",
    input.sourcePath,
  ];

  if (!sourceMeta.hasAudio) {
    args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
  }
  const musicInputIdx = sourceMeta.hasAudio ? 1 : 2;
  if (input.backgroundMusicPath) {
    args.push("-stream_loop", "-1", "-i", input.backgroundMusicPath);
  }

  args.push("-t", outDurationSec.toFixed(3));

  const sharedVisualOpts = {
    srcWidth: sourceMeta.width,
    srcHeight: sourceMeta.height,
    aspectRatio: input.aspectRatio,
    customDimensions: input.customDimensions,
    cropZoom: input.cropZoom,
    cropPanX: input.cropPanX,
    cropPanY: input.cropPanY,
    assFilename: hasAssOverlay ? assFilename : null,
    transitionIn: input.transitionIn,
    transitionOut: input.transitionOut,
    transitionStyle: input.transitionStyle,
    fadeDur,
    durationSec,
    subjectEmphasis: input.subjectEmphasis,
    punchZoomEnabled: input.punchZoomEnabled,
    punchZoomIntensity: input.punchZoomIntensity,
    cameraMotion: input.cameraMotion,
    playbackSpeed,
    colorGradePreset: input.colorGradePreset,
    brightness: input.brightness,
    contrast: input.contrast,
    saturation: input.saturation,
    vignetteStrength: input.vignetteStrength,
    filmGrainStrength: input.filmGrainStrength,
    motionBlurEnabled: input.motionBlurEnabled,
    impactFlashEnabled: input.impactFlashEnabled,
    beatTimestampsSec: input.beatTimestampsSec,
    outputFps,
  };

  let videoFilterComplex = "";
  let videoMapLabel = "[vout]";

  if (layoutMode === "stream_split" && input.streamLayout) {
    const splitPlan = buildStreamSplitFilterComplex({
      ...sharedVisualOpts,
      streamLayout: input.streamLayout,
      seamAccentColor: input.seamAccentColor,
    });
    videoFilterComplex = splitPlan.filterComplex;
    videoMapLabel = splitPlan.videoMapLabel;
  } else if (layoutMode === "subject_focus") {
    const focusPlan = buildSubjectFocusFilterComplex({
      ...sharedVisualOpts,
      cropMode: input.cropMode,
      customCrop: input.customCrop,
      streamLayout: input.streamLayout,
    });
    videoFilterComplex = focusPlan.filterComplex;
    videoMapLabel = focusPlan.videoMapLabel;
  } else if (layoutMode === "blur_backdrop") {
    const blurPlan = buildBlurBackdropFilterComplex({
      ...sharedVisualOpts,
      cropMode: input.cropMode,
      customCrop: input.customCrop,
    });
    videoFilterComplex = blurPlan.filterComplex;
    videoMapLabel = blurPlan.videoMapLabel;
  } else {
    const vfFilters: string[] = [singleCrop!.filterString];
    const motionFilter = buildCameraMotionFilter({
      cameraMotion: input.cameraMotion,
      punchZoomEnabled: input.punchZoomEnabled,
      punchZoomIntensity: input.punchZoomIntensity,
      beatTimestampsSec: input.beatTimestampsSec,
      outW: targetWidth,
      outH: targetHeight,
      fps: outputFps,
      durationSec,
    });
    if (motionFilter) vfFilters.push(motionFilter);
    vfFilters.push(...buildVisualEffectsChain(sharedVisualOpts));
    appendTransitionAndSpeedFilters(vfFilters, sharedVisualOpts);
    if (hasAssOverlay) {
      vfFilters.push(`ass=${assFilename}`);
    }
    videoFilterComplex = `[0:v]${vfFilters.join(",")}[vout]`;
    videoMapLabel = "[vout]";
  }

  if (hasMusicTrack) {
    const musicVol = Math.max(0, Math.min(1, input.musicVolume ?? 0.25));
    const audioParts: string[] = [];
    if (sourceMeta.hasAudio) {
      const spChain =
        audioFilters.length > 0 ? audioFilters.join(",") : "anull";
      audioParts.push(`[0:a:0]${spChain}[speech]`);
      if (input.musicDucking ?? true) {
        audioParts.push(
          `[speech]asplit=2[sp_sc][sp_mix]`,
          `[${musicInputIdx}:a:0]volume=${musicVol.toFixed(2)}[mus]`,
          `[mus][sp_sc]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=350[mus_duck]`,
          `[sp_mix][mus_duck]amix=inputs=2:duration=first:dropout_transition=0.5[aout]`
        );
      } else {
        audioParts.push(
          `[${musicInputIdx}:a:0]volume=${musicVol.toFixed(2)}[mus]`,
          `[speech][mus]amix=inputs=2:duration=first:dropout_transition=0.5[aout]`
        );
      }
    } else {
      audioParts.push(
        `[${musicInputIdx}:a:0]volume=${musicVol.toFixed(2)},atrim=0:${outDurationSec.toFixed(3)}[aout]`
      );
    }
    args.push(
      "-filter_complex",
      `${videoFilterComplex};${audioParts.join(";")}`,
      "-map",
      videoMapLabel,
      "-map",
      "[aout]",
      "-shortest"
    );
  } else {
    args.push("-filter_complex", videoFilterComplex, "-map", videoMapLabel);
    if (sourceMeta.hasAudio) {
      args.push("-map", "0:a:0");
      if (audioFilters.length > 0) {
        args.push("-af", audioFilters.join(","));
      }
    } else {
      args.push("-map", "1:a:0", "-shortest");
    }
  }

  const requestedMode =
    input.videoEncoder ?? (await getRuntimeSettings()).videoEncoder;
  const encoderCaps = await getEncoderCapabilities({ signal: input.signal });
  const initialSelection = selectVideoEncoder(requestedMode, encoderCaps);

  const buildRenderArgs = (encoder: ResolvedVideoEncoder): string[] => [
    ...args,
    ...getVideoEncoderArgs(encoder),
    "-r",
    String(outputFps),
    "-movflags",
    "+faststart",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-avoid_negative_ts",
    "make_zero",
    "-progress",
    "pipe:1",
    "-nostats",
    input.outputPath,
  ];

  let lastReported = -1;

  const attemptRender = async (encoder: ResolvedVideoEncoder) => {
    if (input.signal?.aborted) {
      throw createAbortError("Clip render aborted.");
    }

    const result = await runSpawnedProcess(ffmpegBin, buildRenderArgs(encoder), {
      cwd: input.workDir,
      timeoutMs: 600_000,
      signal: input.signal,
      jobId: input.jobId,
      label: `ffmpeg-render-${encoder}`,
      onStdoutLine: (line) => {
        if (!input.onProgress) return;
        if (line.startsWith("out_time_us=")) {
          const us = Number(line.slice("out_time_us=".length));
          if (Number.isFinite(us) && us >= 0) {
            const pct = Math.min(
              98,
              Math.max(1, Math.round((us / 1_000_000 / outDurationSec) * 100))
            );
            if (pct > lastReported) {
              lastReported = pct;
              input.onProgress(pct);
            }
          }
        }
      },
    });

    if (result.code !== 0) {
      throw new Error(
        `FFmpeg render failed (exit ${result.code}): ${result.stderr.slice(-500)}`
      );
    }

    const [stat, outMeta] = await Promise.all([
      fsp.stat(input.outputPath),
      probeMediaFile(input.outputPath, {
        signal: input.signal,
        jobId: input.jobId,
      }),
    ]);

    if (outMeta.width !== targetWidth || outMeta.height !== targetHeight) {
      throw new Error(
        `Rendered video output dimensions (${outMeta.width}x${outMeta.height}) did not match ${targetWidth}x${targetHeight}.`
      );
    }
    if (!outMeta.hasVideo || !outMeta.hasAudio) {
      throw new Error(
        `Rendered video is missing required streams (hasVideo=${outMeta.hasVideo}, hasAudio=${outMeta.hasAudio}).`
      );
    }

    return { stat, outMeta };
  };

  let videoEncoderUsed: ResolvedVideoEncoder = initialSelection.encoder;
  let usedHardwareFallback = Boolean(initialSelection.fallbackReason);
  let verifiedOutput: { stat: { size: number }; outMeta: MediaMetadata };

  if (initialSelection.fallbackReason) {
    log.warn({
      event: "render.encoder_pre_fallback",
      jobId: input.jobId,
      reason: initialSelection.fallbackReason,
    });
  }

  try {
    verifiedOutput = await attemptRender(videoEncoderUsed);
  } catch (err) {
    if (
      input.signal?.aborted ||
      isAbortError(err) ||
      videoEncoderUsed === "libx264"
    ) {
      throw err;
    }

    const reason = err instanceof Error ? err.message : String(err);
    log.warn({
      event: "render.gpu_fallback_libx264",
      failedEncoder: videoEncoderUsed,
      jobId: input.jobId,
      reason: reason.slice(0, 400),
    });

    await fsp.rm(input.outputPath, { force: true }).catch(() => undefined);
    if (input.signal?.aborted) {
      throw createAbortError("Clip render aborted before CPU fallback.");
    }

    videoEncoderUsed = "libx264";
    usedHardwareFallback = true;
    lastReported = -1;
    verifiedOutput = await attemptRender("libx264");
  }

  input.onProgress?.(100);

  return {
    outputPath: input.outputPath,
    assFilePath,
    assContent,
    metadata: verifiedOutput.outMeta,
    fileSizeBytes: verifiedOutput.stat.size,
    renderDurationMs: Date.now() - startedAt,
    videoEncoderUsed,
    usedHardwareFallback,
  };
}
