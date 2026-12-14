import path from "path";
import { z } from "zod";

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "application/octet-stream", // Some browsers/tools send octet-stream for .mkv/.mov; extension check still applies
]);

export const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".mkv"]);

export const ALLOWED_SUBTITLE_EXTENSIONS = new Set([".srt", ".vtt"]);

export const MAX_SUBTITLE_SIZE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_TARGET_PLATFORMS = [
  "tiktok",
  "reels",
  "shorts",
  "youtube",
  "linkedin",
] as const;

export const ALLOWED_EDITING_STYLES = [
  "dynamic",
  "viral_reaction",
  "streamer_split",
  "subject_spotlight",
  "clean",
  "podcast",
  "educational",
  "cinematic",
] as const;

export const ALLOWED_TRANSCRIPTION_LANGUAGES = [
  "auto",
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "it",
  "ja",
  "ko",
  "zh",
  "hi",
  "ar",
] as const;

export type TranscriptionLanguage =
  (typeof ALLOWED_TRANSCRIPTION_LANGUAGES)[number];

export const TRANSCRIPTION_LANGUAGE_LABELS: Record<
  TranscriptionLanguage,
  string
> = {
  auto: "Auto-detect",
  en: "English (en)",
  es: "Spanish (es)",
  fr: "French (fr)",
  de: "German (de)",
  pt: "Portuguese (pt)",
  it: "Italian (it)",
  ja: "Japanese (ja)",
  ko: "Korean (ko)",
  zh: "Chinese (zh)",
  hi: "Hindi (hi)",
  ar: "Arabic (ar)",
};

export const createProjectSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "Project title must be at least 2 characters.")
    .max(120, "Project title must be at most 120 characters."),
  description: z
    .string()
    .trim()
    .max(1000, "Description must be at most 1000 characters.")
    .optional()
    .or(z.literal("")),
  referenceUrl: z
    .string()
    .trim()
    .max(500, "Reference URL is too long.")
    .optional()
    .or(z.literal("")),
  editingInstructions: z
    .string()
    .trim()
    .max(2000, "Editing instructions must be at most 2000 characters.")
    .optional()
    .or(z.literal("")),
  targetPlatform: z.enum(ALLOWED_TARGET_PLATFORMS).default("tiktok"),
  outputAspectRatio: z.enum(["9:16", "1:1", "4:5", "16:9"]).default("9:16"),
  editingStyle: z.enum(ALLOWED_EDITING_STYLES).default("dynamic"),
  defaultCaptionTheme: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]).default("BOLD"),
  desiredClipCount: z.coerce.number().int().min(1).max(12).default(5),
  transcriptionLanguage: z
    .enum(ALLOWED_TRANSCRIPTION_LANGUAGES)
    .optional(),
  autoRenderApproved: z.boolean().default(false),
  thumbnailUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine((val) => val.startsWith("https://"), "Thumbnail URL must use https://")
    .optional()
    .or(z.literal("")),
});

export const updateProjectSchema = createProjectSchema.partial();

export function validateReferenceUrl(url: string | undefined | null): {
  valid: boolean;
  normalized: string | null;
  error?: string;
} {
  if (!url || !url.trim()) {
    return { valid: true, normalized: null };
  }
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        valid: false,
        normalized: null,
        error: "Reference URL must start with http:// or https://.",
      };
    }
    return { valid: true, normalized: parsed.toString() };
  } catch {
    return {
      valid: false,
      normalized: null,
      error: "Reference URL is not a valid URL.",
    };
  }
}

export function validateUploadFileDescriptor(input: {
  filename: string;
  mimeType: string;
  fileSizeBytes?: number;
  maxUploadSizeBytes: number;
  ownershipConfirmed: boolean;
}): { valid: true; extension: string } | { valid: false; error: string } {
  if (!input.ownershipConfirmed) {
    return {
      valid: false,
      error:
        'You must confirm: "I own this video or have the right to edit and export it." before uploading.',
    };
  }

  const ext = path.extname(input.filename || "").toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Unsupported video file extension "${ext || "none"}". Allowed formats: .mp4, .mov, .webm, .mkv.`,
    };
  }

  const normalizedMime = (input.mimeType || "").toLowerCase().split(";")[0].trim();
  if (normalizedMime && !ALLOWED_VIDEO_MIME_TYPES.has(normalizedMime)) {
    return {
      valid: false,
      error: `Unsupported MIME type "${normalizedMime}". Upload an MP4, MOV, WebM, or MKV video file.`,
    };
  }

  if (
    typeof input.fileSizeBytes === "number" &&
    (input.fileSizeBytes <= 0 || input.fileSizeBytes > input.maxUploadSizeBytes)
  ) {
    const maxMb = Math.round(input.maxUploadSizeBytes / (1024 * 1024));
    return {
      valid: false,
      error:
        input.fileSizeBytes <= 0
          ? "Uploaded video file is empty."
          : `Video file exceeds maximum allowed size of ${maxMb} MB.`,
    };
  }

  return { valid: true, extension: ext };
}

export function validateSubtitleDescriptor(input: {
  filename: string;
  fileSizeBytes: number;
}): { valid: true; format: "srt" | "vtt" } | { valid: false; error: string } {
  const ext = path.extname(input.filename || "").toLowerCase();
  if (!ALLOWED_SUBTITLE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: "Optional subtitle sidecar must be an .srt or .vtt file.",
    };
  }
  if (input.fileSizeBytes <= 0 || input.fileSizeBytes > MAX_SUBTITLE_SIZE_BYTES) {
    return {
      valid: false,
      error: "Subtitle file must be between 1 byte and 5 MB.",
    };
  }
  return { valid: true, format: ext === ".vtt" ? "vtt" : "srt" };
}
