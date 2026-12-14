import { createHash } from "crypto";
import type { CaptionTheme, CropMode, JobStatus } from "@prisma/client";
import type { RenderSettings } from "@/lib/validation/clip";

export const ALLOWED_JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  QUEUED: ["PROCESSING", "FAILED", "CANCELLED"],
  PROCESSING: ["SUCCEEDED", "FAILED", "CANCELLED"],
  SUCCEEDED: [],
  FAILED: ["QUEUED"],
  CANCELLED: ["QUEUED"],
};

export function canTransitionJobStatus(from: JobStatus, to: JobStatus): boolean {
  if (from === to) return true;
  return ALLOWED_JOB_TRANSITIONS[from].includes(to);
}

export function assertValidJobTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransitionJobStatus(from, to)) {
    throw new Error(`Invalid job state transition from ${from} to ${to}`);
  }
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return status === "SUCCEEDED" || status === "FAILED" || status === "CANCELLED";
}

export function canRetryJobStatus(status: JobStatus): boolean {
  return status === "FAILED" || status === "CANCELLED";
}

export interface RenderIdempotencyInput {
  candidateId: string;
  startSec: number;
  endSec: number;
  titleText: string;
  captionTheme: CaptionTheme;
  cropMode: CropMode;
  aspectRatio?: string;
  customCropX: number | null;
  customCropY: number | null;
  customCropWidth: number | null;
  customCropHeight: number | null;
  normalizeAudio: boolean;
  captionsHash: string;
  renderSettingsHash?: string;
}

export function buildRenderIdempotencyKey(input: RenderIdempotencyInput): string {
  const normalized = JSON.stringify({
    candidateId: input.candidateId,
    startSec: Number(input.startSec.toFixed(3)),
    endSec: Number(input.endSec.toFixed(3)),
    titleText: input.titleText.trim(),
    captionTheme: input.captionTheme,
    cropMode: input.cropMode,
    aspectRatio: input.aspectRatio ?? "9:16",
    customCropX:
      input.customCropX !== null ? Number(input.customCropX.toFixed(4)) : null,
    customCropY:
      input.customCropY !== null ? Number(input.customCropY.toFixed(4)) : null,
    customCropWidth:
      input.customCropWidth !== null
        ? Number(input.customCropWidth.toFixed(4))
        : null,
    customCropHeight:
      input.customCropHeight !== null
        ? Number(input.customCropHeight.toFixed(4))
        : null,
    normalizeAudio: input.normalizeAudio,
    captionsHash: input.captionsHash,
    renderSettingsHash: input.renderSettingsHash ?? "",
  });

  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 24);
  return `render:${input.candidateId}:${digest}`;
}

export function hashCaptionPayload(captions: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(captions ?? []))
    .digest("hex")
    .slice(0, 16);
}

export function hashRenderSettings(settings: RenderSettings): string {
  const { captionShowSafeAreaGuides: _ignoredUiGuide, ...hashableSettings } =
    settings;
  void _ignoredUiGuide;
  return createHash("sha256")
    .update(JSON.stringify(hashableSettings))
    .digest("hex")
    .slice(0, 12);
}
