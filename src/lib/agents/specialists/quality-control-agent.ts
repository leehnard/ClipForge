import { resolveAspectRatioDimensions } from "@/lib/ffmpeg/crop";
import { probeMediaFile } from "@/lib/ffmpeg/probe";
import { isAbortError } from "@/lib/process-registry";
import type { StorageAdapter } from "@/lib/storage/types";
import { validateClipEditConstraints } from "@/lib/validation/clip";
import type { CaptionCuePlan, QcCheckItem, QcReport, StructuredEditPlan } from "../types";

export async function runPreRenderQc(params: {
  plan: StructuredEditPlan;
  sourceStorageKey: string;
  sourceDurationSec: number;
  captionCues: CaptionCuePlan[];
  storage: StorageAdapter;
  isPlaceholderTranscript?: boolean;
}): Promise<QcReport> {
  const issues: QcCheckItem[] = [];
  const { plan, sourceDurationSec, captionCues, storage } = params;

  const sourceExists = await storage.headObject(params.sourceStorageKey);
  if (!sourceExists || sourceExists.sizeBytes <= 0) {
    issues.push({
      code: "SOURCE_ASSET_MISSING",
      severity: "error",
      message: "Source video asset could not be verified in object storage.",
      fixable: false,
      field: "sourceStorageKey",
    });
  }

  const constraintCheck = validateClipEditConstraints(
    {
      startSec: plan.startSec,
      endSec: plan.endSec,
      titleText: plan.titleText,
      captionTheme: plan.captionStyle,
      cropMode: plan.cropMode,
      aspectRatio: plan.aspectRatio,
      customCropX: plan.customCropX,
      customCropY: plan.customCropY,
      customCropWidth: plan.customCropWidth,
      customCropHeight: plan.customCropHeight,
      normalizeAudio: plan.normalizeAudio,
      captionSegments: captionCues,
      renderSettings: plan.renderSettings,
    },
    sourceDurationSec
  );

  for (const errMsg of constraintCheck.errors) {
    const isBoundaryFixable =
      errMsg.includes("exceeds source video duration") ||
      errMsg.includes("at least");
    issues.push({
      code: isBoundaryFixable ? "BOUNDARY_OUT_OF_RANGE" : "INVALID_EDIT_PLAN",
      severity: "error",
      message: errMsg,
      fixable: isBoundaryFixable,
      field: "startSec/endSec",
    });
  }

  for (const warnMsg of constraintCheck.warnings) {
    issues.push({
      code: "DURATION_ADVISORY",
      severity: "warning",
      message: warnMsg,
      fixable: false,
    });
  }

  // Check caption timing overlaps and emptiness
  for (const cue of captionCues) {
    if (cue.endSec <= cue.startSec) {
      issues.push({
        code: "CAPTION_TIMING_INVERTED",
        severity: "error",
        message: `Caption cue "${cue.text.slice(0, 30)}" has endSec <= startSec.`,
        fixable: true,
        field: "captionCues",
      });
    } else if (cue.endSec < plan.startSec - 0.1 || cue.startSec > plan.endSec + 0.1) {
      issues.push({
        code: "CAPTION_OUTSIDE_CLIP",
        severity: "warning",
        message: `Caption cue "${cue.text.slice(0, 24)}" falls outside clip boundaries and will be clipped.`,
        fixable: false,
      });
    }
  }

  if (captionCues.length === 0) {
    issues.push({
      code: "NO_CAPTIONS",
      severity: "warning",
      message: "No transcript cues overlap this segment; output will render without burned-in captions.",
      fixable: false,
    });
  } else if (
    params.isPlaceholderTranscript &&
    captionCues.every((c) => /^Audio segment \d+ \(/i.test(c.text.trim()))
  ) {
    issues.push({
      code: "PLACEHOLDER_TRANSCRIPT",
      severity: "warning",
      message:
        "Captions currently contain dev-local audio-window placeholders, not speech-to-text transcription. Configure GEMINI_API_KEY/OPENAI_API_KEY or import an .srt/.vtt file.",
      fixable: false,
    });
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  const allErrorsFixable =
    hasErrors && issues.filter((i) => i.severity === "error").every((i) => i.fixable);

  return {
    phase: "pre-render",
    passed: !hasErrors,
    fixable: allErrorsFixable,
    checkedAt: new Date().toISOString(),
    issues,
    summary: hasErrors
      ? `Pre-render QC flagged ${issues.filter((i) => i.severity === "error").length} error(s).`
      : `Pre-render QC passed (${plan.aspectRatio}, ${captionCues.length} caption cues).`,
  };
}

export async function runPostRenderQc(params: {
  renderedFilePath: string;
  subtitleStorageKey: string | null;
  expectedAspectRatio: string;
  expectedCustomDimensions?: { width?: number | null; height?: number | null } | null;
  playbackSpeed?: number;
  expectedDurationSec: number;
  expectedHasCaptions: boolean;
  isPlaceholderTranscript?: boolean;
  storage: StorageAdapter;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<QcReport> {
  const issues: QcCheckItem[] = [];
  const expectedDims = resolveAspectRatioDimensions(
    params.expectedAspectRatio,
    params.expectedCustomDimensions
  );
  const speed = Math.max(0.5, Math.min(2, params.playbackSpeed ?? 1));
  const scaledExpectedDurationSec = params.expectedDurationSec / speed;

  let meta;
  let fileSizeBytes = 0;
  try {
    const fsp = await import("fs/promises");
    const [stat, probed] = await Promise.all([
      fsp.stat(params.renderedFilePath),
      probeMediaFile(params.renderedFilePath, {
        signal: params.signal,
        jobId: params.jobId,
      }),
    ]);
    fileSizeBytes = stat.size;
    meta = probed;
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw err;
    }
    return {
      phase: "post-render",
      passed: false,
      fixable: false,
      checkedAt: new Date().toISOString(),
      issues: [
        {
          code: "PROBE_FAILED",
          severity: "error",
          message:
            err instanceof Error
              ? `Rendered output failed media inspection: ${err.message}`
              : "Rendered output failed media inspection.",
          fixable: false,
        },
      ],
      summary: "Post-render QC failed: output file could not be verified by ffprobe.",
    };
  }

  if (fileSizeBytes < 1024) {
    issues.push({
      code: "FILE_TOO_SMALL",
      severity: "error",
      message: `Rendered MP4 size (${fileSizeBytes} bytes) is abnormally small.`,
      fixable: false,
    });
  }

  if (!meta.hasVideo) {
    issues.push({
      code: "MISSING_VIDEO_STREAM",
      severity: "error",
      message: "Rendered file is missing a video stream.",
      fixable: false,
    });
  }

  if (!meta.hasAudio) {
    issues.push({
      code: "MISSING_AUDIO_STREAM",
      severity: "error",
      message: "Rendered file is missing an audio stream.",
      fixable: false,
    });
  }

  if (meta.width !== expectedDims.width || meta.height !== expectedDims.height) {
    issues.push({
      code: "DIMENSION_MISMATCH",
      severity: "error",
      message: `Expected ${expectedDims.width}x${expectedDims.height} (${expectedDims.aspectRatio}), got ${meta.width}x${meta.height}.`,
      fixable: true,
    });
  } else if (meta.width > 0 && meta.height > 0) {
    const actualRatio = meta.width / meta.height;
    const ratioDiffPct = Math.abs(actualRatio - expectedDims.ratio) / expectedDims.ratio;
    if (ratioDiffPct > 0.005) {
      issues.push({
        code: "ASPECT_RATIO_DRIFT",
        severity: "error",
        message: `Aspect ratio drifted by ${(ratioDiffPct * 100).toFixed(2)}% from ${expectedDims.aspectRatio}.`,
        fixable: true,
      });
    }
  }

  if (Math.abs(meta.durationSec - scaledExpectedDurationSec) > 1.5) {
    issues.push({
      code: "DURATION_DRIFT",
      severity: "warning",
      message: `Rendered duration ${meta.durationSec.toFixed(2)}s differs from planned ${scaledExpectedDurationSec.toFixed(2)}s.`,
      fixable: false,
    });
  }

  if (params.expectedHasCaptions && params.subtitleStorageKey) {
    const subHead = await params.storage.headObject(params.subtitleStorageKey);
    if (!subHead || subHead.sizeBytes <= 0) {
      issues.push({
        code: "SUBTITLE_ASSET_MISSING",
        severity: "error",
        message: "Generated ASS subtitle artifact was not stored.",
        fixable: true,
      });
    }
  }

  if (params.expectedHasCaptions && params.isPlaceholderTranscript) {
    issues.push({
      code: "PLACEHOLDER_TRANSCRIPT",
      severity: "warning",
      message:
        "Burned captions used dev-local audio-window placeholders instead of verbatim speech-to-text.",
      fixable: false,
    });
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  const allFixable =
    hasErrors && issues.filter((i) => i.severity === "error").every((i) => i.fixable);

  return {
    phase: "post-render",
    passed: !hasErrors,
    fixable: allFixable,
    checkedAt: new Date().toISOString(),
    issues,
    summary: hasErrors
      ? `Post-render QC failed: ${issues
          .filter((i) => i.severity === "error")
          .map((i) => i.message)
          .join("; ")}`
      : `Post-render QC verified ${meta.width}x${meta.height} (${meta.videoCodec}/${meta.audioCodec}, ${meta.durationSec.toFixed(1)}s).`,
    metadata: {
      width: meta.width,
      height: meta.height,
      durationSec: meta.durationSec,
      fileSizeBytes,
      hasVideo: meta.hasVideo,
      hasAudio: meta.hasAudio,
    },
  };
}
