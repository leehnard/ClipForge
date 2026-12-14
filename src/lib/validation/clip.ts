import { z } from "zod";

export const MIN_EDIT_DURATION_SEC = 3;
export const RECOMMENDED_MIN_CLIP_SEC = 15;
export const RECOMMENDED_MAX_CLIP_SEC = 60;
export const MAX_EDIT_DURATION_SEC = 180;

export const ALLOWED_ASPECT_RATIOS = [
  "9:16",
  "1:1",
  "4:5",
  "16:9",
  "3:4",
  "custom",
] as const;
export type AspectRatio = (typeof ALLOWED_ASPECT_RATIOS)[number];

export const CAPTION_PRESET_IDS = [
  "clean_minimal",
  "bold_creator",
  "gaming_highlight",
  "tiktok_dynamic",
  "no_background",
  "classic_subtitle",
  "karaoke_word_highlight",
] as const;
export type CaptionPresetId = (typeof CAPTION_PRESET_IDS)[number];

export const CAPTION_FONT_FAMILIES = [
  "Arial",
  "Bahnschrift",
  "Calibri",
  "DejaVu Sans",
  "Georgia",
  "Impact",
  "Segoe UI",
] as const;
export type CaptionFontFamily = (typeof CAPTION_FONT_FAMILIES)[number];

export const CAPTION_ANIMATION_STYLES = [
  "none",
  "pop",
  "fade",
  "slide_up",
  "karaoke",
] as const;
export type CaptionAnimationStyle = (typeof CAPTION_ANIMATION_STYLES)[number];

export const REFRAME_MODES = [
  "auto_track",
  "center_subject",
  "face_priority",
  "character_priority",
  "manual",
] as const;
export type ReframeMode = (typeof REFRAME_MODES)[number];

export const CAMERA_MOTION_PRESETS = [
  "none",
  "smooth_zoom_in",
  "punch_zoom",
  "zoom_out",
  "subtle_drift",
  "shake",
] as const;
export type CameraMotionPreset = (typeof CAMERA_MOTION_PRESETS)[number];

export const COLOR_GRADE_PRESETS = [
  "none",
  "cinematic",
  "vibrant_gaming",
  "warm_vlog",
  "mono_contrast",
] as const;
export type ColorGradePreset = (typeof COLOR_GRADE_PRESETS)[number];

export const TRANSITION_STYLES = [
  "cut",
  "fade",
  "flash",
  "zoom_in",
  "wipe",
] as const;
export type TransitionStyle = (typeof TRANSITION_STYLES)[number];

export const SOCIAL_CAPTION_STYLES = [
  "gen_z",
  "funny_meme",
  "viral_hook",
  "gaming_creator",
  "storytelling",
  "minimal",
  "hype",
  "engagement",
  "professional",
] as const;
export type SocialCaptionStyle = (typeof SOCIAL_CAPTION_STYLES)[number];

export const SOCIAL_PLATFORMS = [
  "tiktok",
  "instagram_reels",
  "youtube_shorts",
  "facebook_reels",
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const LAYOUT_MODES = [
  "single",
  "stream_split",
  "subject_focus",
  "blur_backdrop",
] as const;
export type LayoutMode = (typeof LAYOUT_MODES)[number];

export const REFERENCE_STYLES = [
  "none",
  "viral_reaction_cut",
  "streamer_split_pro",
  "subject_spotlight",
  "clean_creator",
] as const;
export type ReferenceStyleId = (typeof REFERENCE_STYLES)[number];

export const SUBJECT_EMPHASIS_MODES = [
  "none",
  "vignette_pop",
  "crisp_contrast",
] as const;
export type SubjectEmphasisMode = (typeof SUBJECT_EMPHASIS_MODES)[number];

export const PACING_CADENCES = ["relaxed", "balanced", "fast"] as const;
export type PacingCadence = (typeof PACING_CADENCES)[number];

export const WATERMARK_POSITIONS = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;
export type WatermarkPosition = (typeof WATERMARK_POSITIONS)[number];

export const normalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.05).max(1),
  height: z.number().min(0.05).max(1),
});
export type NormalizedRect = z.infer<typeof normalizedRectSchema>;

export const gameplayTrackPointSchema = z.object({
  tSec: z.number().min(0),
  x: z.number().min(0).max(1),
});
export type GameplayTrackPoint = z.infer<typeof gameplayTrackPointSchema>;

export const subjectTrackFrameSchema = z.object({
  tSec: z.number().min(0),
  detected: z.boolean(),
  confidence: z.number().min(0).max(1),
  subjectBox: normalizedRectSchema.nullable(),
  cropBox: normalizedRectSchema,
  subjectAreaInsideCropPct: z.number().min(0).max(100),
});
export type SubjectTrackFrame = z.infer<typeof subjectTrackFrameSchema>;

export const trackingMetricsSchema = z.object({
  evaluatedFrames: z.number().int().min(0),
  detectedFrames: z.number().int().min(0),
  recallPct: z.number().min(0).max(100),
  avgConfidence: z.number().min(0).max(1),
  framesWith95PctCoverage: z.number().int().min(0),
  coverage95PctRate: z.number().min(0).max(100),
  maxTrackingGapSec: z.number().min(0),
  sceneCutTimesSec: z.array(z.number().min(0)).max(60).default([]),
  reactionPeakTimesSec: z.array(z.number().min(0)).max(60).default([]),
  detectorType: z.string().max(80).default("saliency-motion-color-heuristic"),
});
export type TrackingMetrics = z.infer<typeof trackingMetricsSchema>;

export const streamLayoutConfigSchema = z.object({
  webcamRect: normalizedRectSchema,
  gameplayRect: normalizedRectSchema,
  splitRatio: z.number().min(0.22).max(0.5).default(0.35),
  autoTrackGameplay: z.boolean().default(true),
  gameplayTrack: z.array(gameplayTrackPointSchema).max(120).optional().default([]),
  subjectTrack: z.array(subjectTrackFrameSchema).max(120).optional().default([]),
  trackingMetrics: trackingMetricsSchema.nullable().optional().default(null),
  webcamSide: z.enum(["left", "right", "custom"]).optional().default("left"),
  detectionConfidence: z.number().min(0).max(1).optional(),
  detectionReason: z.string().max(400).optional(),
});
export type StreamLayoutConfig = z.infer<typeof streamLayoutConfigSchema>;

export const renderSettingsSchema = z.object({
  referenceStyle: z.enum(REFERENCE_STYLES).default("none"),
  captionPosition: z.enum(["bottom", "center", "top"]).default("bottom"),
  captionPrimaryColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Color must be #RRGGBB hex.")
    .default("#FFFFFF"),
  captionHighlightColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Highlight color must be #RRGGBB hex.")
    .default("#FFE826"),
  captionFontScale: z.number().min(0.75).max(1.4).default(1.0),
  captionOutlineWidth: z.number().int().min(2).max(10).default(6),
  captionBurstMode: z.boolean().default(false),
  captionAlternateColors: z.boolean().default(false),
  captionSafeAreaInsetPct: z.number().int().min(5).max(12).default(5),
  emphasisWords: z.array(z.string().trim().min(1).max(40)).max(40).default([]),
  transitionIn: z.enum(["none", "fade"]).default("none"),
  transitionOut: z.enum(["none", "fade"]).default("none"),
  transitionDurationSec: z.number().min(0).max(1.0).default(0.25),
  layoutMode: z.enum(LAYOUT_MODES).default("single"),
  streamLayout: streamLayoutConfigSchema.nullable().optional().default(null),
  subjectEmphasis: z.enum(SUBJECT_EMPHASIS_MODES).default("none"),
  punchZoomEnabled: z.boolean().default(false),
  punchZoomIntensity: z.number().min(1.04).max(1.2).default(1.1),
  impactFlashEnabled: z.boolean().default(false),
  pacingCadence: z.enum(PACING_CADENCES).default("balanced"),
  beatTimestampsSec: z.array(z.number().min(0)).max(40).default([]),
  outputFps: z.union([z.literal(30), z.literal(60)]).default(30),
  watermarkText: z.string().trim().max(40).default(""),
  watermarkPosition: z.enum(WATERMARK_POSITIONS).default("top-right"),
  watermarkOpacity: z.number().min(0.2).max(0.85).default(0.55),
  seamAccentColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Seam color must be #RRGGBB hex.")
    .default("#0F172A"),
  // Caption Studio controls
  captionPreset: z.enum(CAPTION_PRESET_IDS).nullable().optional().default(null),
  showCaptionBackground: z.boolean().nullable().optional().default(null),
  captionBackgroundColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Background color must be #RRGGBB hex.")
    .default("#0F172A"),
  captionBackgroundOpacity: z.number().min(0).max(1).default(0.72),
  captionBackgroundRadius: z.number().int().min(0).max(24).default(10),
  captionBackgroundPadding: z.number().int().min(2).max(24).default(10),
  captionFontFamily: z.enum(CAPTION_FONT_FAMILIES).default("DejaVu Sans"),
  captionFontWeight: z.enum(["normal", "bold", "black"]).default("bold"),
  captionOutlineColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Outline color must be #RRGGBB hex.")
    .default("#000000"),
  captionShadowDepth: z.number().int().min(0).max(8).default(2),
  captionLineSpacing: z.number().min(0.9).max(1.8).default(1.15),
  captionAnimation: z.enum(CAPTION_ANIMATION_STYLES).default("none"),
  captionShowSafeAreaGuides: z.boolean().default(false),
  // Post-generation aspect ratio, interactive crop & auto-reframe controls
  customAspectWidth: z.number().int().min(360).max(1920).default(1080),
  customAspectHeight: z.number().int().min(360).max(1920).default(1920),
  cropZoom: z.number().min(1).max(3).default(1),
  cropPanX: z.number().min(-0.5).max(0.5).default(0),
  cropPanY: z.number().min(-0.5).max(0.5).default(0),
  cropLocked: z.boolean().default(false),
  reframeMode: z.enum(REFRAME_MODES).default("auto_track"),
  // Creative motion, speed, grading & transition effects
  cameraMotion: z.enum(CAMERA_MOTION_PRESETS).default("none"),
  playbackSpeed: z.number().min(0.5).max(2).default(1),
  colorGradePreset: z.enum(COLOR_GRADE_PRESETS).default("none"),
  brightness: z.number().min(-0.3).max(0.3).default(0),
  contrast: z.number().min(0.7).max(1.5).default(1),
  saturation: z.number().min(0).max(2).default(1),
  vignetteStrength: z.number().min(0).max(1).default(0),
  filmGrainStrength: z.number().min(0).max(1).default(0),
  motionBlurEnabled: z.boolean().default(false),
  transitionStyle: z.enum(TRANSITION_STYLES).default("cut"),
  // Audio enhancement & user-uploaded music
  noiseReduction: z.boolean().default(false),
  voiceEnhancement: z.boolean().default(false),
  audioFadeInSec: z.number().min(0).max(3).default(0),
  audioFadeOutSec: z.number().min(0).max(3).default(0),
  backgroundMusicKey: z.string().max(400).nullable().optional().default(null),
  backgroundMusicName: z.string().max(160).nullable().optional().default(null),
  musicVolume: z.number().min(0).max(1).default(0.25),
  musicDucking: z.boolean().default(true),
});

export type RenderSettings = z.infer<typeof renderSettingsSchema>;

export const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  referenceStyle: "none",
  captionPosition: "bottom",
  captionPrimaryColor: "#FFFFFF",
  captionHighlightColor: "#FFE826",
  captionFontScale: 1.0,
  captionOutlineWidth: 6,
  captionBurstMode: false,
  captionAlternateColors: false,
  captionSafeAreaInsetPct: 5,
  emphasisWords: [],
  transitionIn: "none",
  transitionOut: "none",
  transitionDurationSec: 0.25,
  layoutMode: "single",
  streamLayout: null,
  subjectEmphasis: "none",
  punchZoomEnabled: false,
  punchZoomIntensity: 1.1,
  impactFlashEnabled: false,
  pacingCadence: "balanced",
  beatTimestampsSec: [],
  outputFps: 30,
  watermarkText: "",
  watermarkPosition: "top-right",
  watermarkOpacity: 0.55,
  seamAccentColor: "#0F172A",
  captionPreset: null,
  showCaptionBackground: null,
  captionBackgroundColor: "#0F172A",
  captionBackgroundOpacity: 0.72,
  captionBackgroundRadius: 10,
  captionBackgroundPadding: 10,
  captionFontFamily: "DejaVu Sans",
  captionFontWeight: "bold",
  captionOutlineColor: "#000000",
  captionShadowDepth: 2,
  captionLineSpacing: 1.15,
  captionAnimation: "none",
  captionShowSafeAreaGuides: false,
  customAspectWidth: 1080,
  customAspectHeight: 1920,
  cropZoom: 1,
  cropPanX: 0,
  cropPanY: 0,
  cropLocked: false,
  reframeMode: "auto_track",
  cameraMotion: "none",
  playbackSpeed: 1,
  colorGradePreset: "none",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignetteStrength: 0,
  filmGrainStrength: 0,
  motionBlurEnabled: false,
  transitionStyle: "cut",
  noiseReduction: false,
  voiceEnhancement: false,
  audioFadeInSec: 0,
  audioFadeOutSec: 0,
  backgroundMusicKey: null,
  backgroundMusicName: null,
  musicVolume: 0.25,
  musicDucking: true,
};

export const creativeSuggestionSchema = z.object({
  id: z.string().min(1).max(80),
  category: z.enum(["framing", "webcam", "caption", "pacing", "effects", "audio"]),
  title: z.string().min(1).max(160),
  detected: z.string().min(1).max(400),
  impactReason: z.string().min(1).max(400),
  recommendation: z.string().min(1).max(400),
  confidence: z.number().min(0).max(1),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  status: z.enum(["pending", "applied", "dismissed"]).default("pending"),
  generatedAt: z.string().max(64).optional(),
  patch: z.object({
    startSec: z.number().min(0).optional(),
    endSec: z.number().positive().optional(),
    cropMode: z.enum(["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"]).optional(),
    captionTheme: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]).optional(),
    aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).optional(),
    customCropX: z.number().min(0).max(1).nullable().optional(),
    customCropY: z.number().min(0).max(1).nullable().optional(),
    customCropWidth: z.number().gt(0.05).max(1).nullable().optional(),
    customCropHeight: z.number().gt(0.05).max(1).nullable().optional(),
    renderSettings: renderSettingsSchema.partial().optional(),
  }),
});
export type CreativeSuggestion = z.infer<typeof creativeSuggestionSchema>;

export const socialCaptionItemSchema = z.object({
  id: z.string().min(1).max(80),
  style: z.enum(SOCIAL_CAPTION_STYLES),
  platform: z.enum(SOCIAL_PLATFORMS),
  hookLine: z.string().min(1).max(200),
  shortCaption: z.string().min(1).max(600),
  longCaption: z.string().min(1).max(2200),
  hashtags: z.array(z.string().min(2).max(60)).max(20),
  ctaLine: z.string().max(240).default(""),
  includeEmojis: z.boolean().default(true),
  editedCaption: z.string().max(2400).optional(),
});
export type SocialCaptionItem = z.infer<typeof socialCaptionItemSchema>;

export const socialCaptionsBundleSchema = z.object({
  generatedAt: z.string().max(64),
  provider: z.string().max(80),
  platform: z.enum(SOCIAL_PLATFORMS),
  includeEmojis: z.boolean(),
  styles: z.array(z.enum(SOCIAL_CAPTION_STYLES)).min(1),
  items: z.array(socialCaptionItemSchema).min(1).max(20),
});
export type SocialCaptionsBundle = z.infer<typeof socialCaptionsBundleSchema>;

export const captionCueSchema = z.object({
  id: z.string().min(1).max(64),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  text: z.string().trim().min(1, "Caption text cannot be empty.").max(300),
});

export const clipEditPatchSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  titleText: z.string().trim().min(1, "Clip title is required.").max(140),
  captionTheme: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]),
  cropMode: z.enum(["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"]),
  aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).default("9:16"),
  customCropX: z.number().min(0).max(1).nullable().optional(),
  customCropY: z.number().min(0).max(1).nullable().optional(),
  customCropWidth: z.number().gt(0.05).max(1).nullable().optional(),
  customCropHeight: z.number().gt(0.05).max(1).nullable().optional(),
  normalizeAudio: z.boolean().default(true),
  captionSegments: z.array(captionCueSchema).max(200).optional(),
  renderSettings: renderSettingsSchema.optional(),
  candidateStatus: z.enum(["PROPOSED", "APPROVED", "REJECTED", "RENDERED"]).optional(),
});

export type ClipEditPatchInput = z.infer<typeof clipEditPatchSchema>;
export type ClipEditValidationInput = Omit<
  ClipEditPatchInput,
  "aspectRatio" | "normalizeAudio"
> & {
  aspectRatio?: AspectRatio;
  normalizeAudio?: boolean;
};

export interface ClipValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateClipEditConstraints(
  input: ClipEditValidationInput,
  sourceDurationSec?: number | null
): ClipValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isFinite(input.startSec) || !Number.isFinite(input.endSec)) {
    errors.push("Start and end timestamps must be valid numbers.");
  }

  if (input.endSec <= input.startSec) {
    errors.push("End time must be strictly greater than start time.");
  }

  const duration = input.endSec - input.startSec;
  if (duration < MIN_EDIT_DURATION_SEC) {
    errors.push(`Clip duration must be at least ${MIN_EDIT_DURATION_SEC} seconds.`);
  }
  if (duration > MAX_EDIT_DURATION_SEC) {
    errors.push(`Clip duration cannot exceed ${MAX_EDIT_DURATION_SEC} seconds.`);
  }

  if (duration >= MIN_EDIT_DURATION_SEC && duration < RECOMMENDED_MIN_CLIP_SEC) {
    warnings.push(
      `Clip is ${duration.toFixed(1)}s; short-form clips typically perform best between 15s and 60s.`
    );
  } else if (duration > RECOMMENDED_MAX_CLIP_SEC) {
    warnings.push(
      `Clip is ${duration.toFixed(1)}s; platforms like Shorts/Reels/TikTok prefer 15–60s highlights.`
    );
  }

  if (typeof sourceDurationSec === "number" && sourceDurationSec > 0) {
    if (input.endSec > sourceDurationSec + 0.05) {
      errors.push(
        `End time (${input.endSec.toFixed(2)}s) exceeds source video duration (${sourceDurationSec.toFixed(2)}s).`
      );
    }
  }

  if (input.cropMode === "CUSTOM") {
    const x = input.customCropX;
    const y = input.customCropY;
    const w = input.customCropWidth;
    const h = input.customCropHeight;
    if (
      x === null ||
      x === undefined ||
      y === null ||
      y === undefined ||
      w === null ||
      w === undefined ||
      h === null ||
      h === undefined
    ) {
      errors.push("Custom crop mode requires X, Y, width, and height coordinates.");
    } else {
      if (x + w > 1.0001) {
        errors.push("Custom crop X + width cannot exceed 1.0 (100% of frame width).");
      }
      if (y + h > 1.0001) {
        errors.push("Custom crop Y + height cannot exceed 1.0 (100% of frame height).");
      }
    }
  }

  const layoutMode = input.renderSettings?.layoutMode ?? "single";
  if (layoutMode === "stream_split") {
    const sl = input.renderSettings?.streamLayout;
    if (!sl) {
      errors.push(
        "Stream split layout mode requires webcam and gameplay region coordinates."
      );
    } else {
      const validateRect = (label: string, rect: NormalizedRect) => {
        if (rect.x + rect.width > 1.0001) {
          errors.push(`${label} X + width cannot exceed 1.0 (100% of frame width).`);
        }
        if (rect.y + rect.height > 1.0001) {
          errors.push(`${label} Y + height cannot exceed 1.0 (100% of frame height).`);
        }
      };
      validateRect("Webcam region", sl.webcamRect);
      validateRect("Gameplay region", sl.gameplayRect);
      if (sl.splitRatio < 0.22 || sl.splitRatio > 0.5) {
        errors.push("Stream split ratio must be between 0.22 and 0.50.");
      }
    }
  } else if (
    (layoutMode === "subject_focus" || layoutMode === "blur_backdrop") &&
    input.renderSettings?.streamLayout
  ) {
    const gr = input.renderSettings.streamLayout.gameplayRect;
    if (gr.x + gr.width > 1.0001 || gr.y + gr.height > 1.0001) {
      errors.push("Gameplay crop region cannot exceed 100% of frame bounds.");
    }
  }

  if (input.aspectRatio === "custom") {
    const cw = input.renderSettings?.customAspectWidth;
    const ch = input.renderSettings?.customAspectHeight;
    if (
      cw !== undefined &&
      ch !== undefined &&
      (cw < 360 || cw > 1920 || ch < 360 || ch > 1920 || cw % 2 !== 0 || ch % 2 !== 0)
    ) {
      errors.push("Custom aspect dimensions must be even integers between 360 and 1920.");
    }
  }

  if (input.captionSegments) {
    for (const cue of input.captionSegments) {
      if (cue.endSec <= cue.startSec) {
        errors.push(`Caption cue "${cue.text.slice(0, 24)}" has invalid timestamps.`);
        break;
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
