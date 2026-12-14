import type { CaptionTheme } from "@prisma/client";
import {
  DEFAULT_RENDER_SETTINGS,
  REFERENCE_STYLES,
  type PacingCadence,
  type ReferenceStyleId,
  type RenderSettings,
  type SubjectEmphasisMode,
} from "@/lib/validation/clip";

export interface ReferenceStyleProfile {
  id: ReferenceStyleId;
  label: string;
  badge: string;
  summary: string;
  appliedTraits: string[];
  unavailableMlTraits: string[];
  defaultCaptionTheme: CaptionTheme;
  defaultCaptionPosition: "bottom" | "center" | "top";
  defaultPacingCadence: PacingCadence;
  defaultSubjectEmphasis: SubjectEmphasisMode;
  punchZoomEnabled: boolean;
  punchZoomIntensity: number;
  impactFlashEnabled: boolean;
  captionBurstMode: boolean;
  captionAlternateColors: boolean;
  captionFontScale: number;
  captionOutlineWidth: number;
  captionSafeAreaInsetPct: number;
  outputFps: 30 | 60;
}

export const REFERENCE_STYLE_PROFILES: Record<
  ReferenceStyleId,
  ReferenceStyleProfile
> = {
  none: {
    id: "none",
    label: "Custom / Manual",
    badge: "Manual",
    summary: "Neutral studio defaults without opinionated stylistic overrides.",
    appliedTraits: [],
    unavailableMlTraits: [],
    defaultCaptionTheme: "BOLD",
    defaultCaptionPosition: "bottom",
    defaultPacingCadence: "balanced",
    defaultSubjectEmphasis: "none",
    punchZoomEnabled: false,
    punchZoomIntensity: 1.1,
    impactFlashEnabled: false,
    captionBurstMode: false,
    captionAlternateColors: false,
    captionFontScale: 1.0,
    captionOutlineWidth: 6,
    captionSafeAreaInsetPct: 5,
    outputFps: 30,
  },
  viral_reaction_cut: {
    id: "viral_reaction_cut",
    label: "Viral Reaction & Fast-Cut",
    badge: "60fps · Reference-Guided",
    summary:
      "Fast-cut vertical cadence with 1–3 word alternating outlined captions, punch-in reaction zoom, subtle beat accents, and subject-aware framing.",
    appliedTraits: [
      "9:16 60 fps output cadence",
      "1–3 word uppercase outlined bursts with alternating accent colors",
      "Controlled reaction punch-in zoom & subtle beat flash accents",
      "Subject-aware split-screen or moving subject-focus framing",
    ],
    unavailableMlTraits: [
      "Neural background removal / red silhouette cutout aura (requires local rembg/onnxruntime segmentation model, not installed)",
    ],
    defaultCaptionTheme: "BOLD",
    defaultCaptionPosition: "center",
    defaultPacingCadence: "fast",
    defaultSubjectEmphasis: "vignette_pop",
    punchZoomEnabled: true,
    punchZoomIntensity: 1.12,
    impactFlashEnabled: true,
    captionBurstMode: true,
    captionAlternateColors: true,
    captionFontScale: 1.08,
    captionOutlineWidth: 7,
    captionSafeAreaInsetPct: 5,
    outputFps: 60,
  },
  streamer_split_pro: {
    id: "streamer_split_pro",
    label: "Streamer Split-Screen Pro",
    badge: "Split · Tracked",
    summary:
      "Upper webcam reaction card stacked over dynamically tracked off-center gameplay with crisp contrast and synchronized word-by-word captions.",
    appliedTraits: [
      "Upper webcam + lower dynamically tracked gameplay stack",
      "Word-by-word highlighted bottom captions inside 5% safe area",
      "Crisp contrast polish & clean divider seam",
    ],
    unavailableMlTraits: [
      "Neural background cutout (uses crisp optical framing & vignette contrast instead)",
    ],
    defaultCaptionTheme: "WORD_BY_WORD",
    defaultCaptionPosition: "bottom",
    defaultPacingCadence: "balanced",
    defaultSubjectEmphasis: "crisp_contrast",
    punchZoomEnabled: false,
    punchZoomIntensity: 1.08,
    impactFlashEnabled: false,
    captionBurstMode: false,
    captionAlternateColors: false,
    captionFontScale: 1.0,
    captionOutlineWidth: 6,
    captionSafeAreaInsetPct: 5,
    outputFps: 30,
  },
  subject_spotlight: {
    id: "subject_spotlight",
    label: "Subject Spotlight 9:16",
    badge: "Subject Focus",
    summary:
      "Full-bleed 9:16 crop that actively follows off-center subject movement with vignette subject emphasis and concise punchy captions.",
    appliedTraits: [
      "Dynamic horizontal subject-following 9:16 pan",
      "Vignette + contrast subject emphasis",
      "1–3 word punchy captions & subtle punch-in zoom",
    ],
    unavailableMlTraits: [
      "Pixel-level foreground cutout mattes (requires local rembg/mediapipe package)",
    ],
    defaultCaptionTheme: "BOLD",
    defaultCaptionPosition: "bottom",
    defaultPacingCadence: "balanced",
    defaultSubjectEmphasis: "vignette_pop",
    punchZoomEnabled: true,
    punchZoomIntensity: 1.08,
    impactFlashEnabled: false,
    captionBurstMode: true,
    captionAlternateColors: false,
    captionFontScale: 1.04,
    captionOutlineWidth: 7,
    captionSafeAreaInsetPct: 5,
    outputFps: 30,
  },
  clean_creator: {
    id: "clean_creator",
    label: "Clean Creator Standard",
    badge: "Minimal",
    summary:
      "Restrained boxed captions, standard 30 fps pacing, and zero artificial motion effects for interviews or commentary.",
    appliedTraits: [
      "Clean boxed bottom captions inside 5% safe margin",
      "Natural 30 fps frame rate with zero flash/zoom distractions",
    ],
    unavailableMlTraits: [],
    defaultCaptionTheme: "CLEAN",
    defaultCaptionPosition: "bottom",
    defaultPacingCadence: "relaxed",
    defaultSubjectEmphasis: "none",
    punchZoomEnabled: false,
    punchZoomIntensity: 1.04,
    impactFlashEnabled: false,
    captionBurstMode: false,
    captionAlternateColors: false,
    captionFontScale: 1.0,
    captionOutlineWidth: 5,
    captionSafeAreaInsetPct: 5,
    outputFps: 30,
  },
};

export const ALTERNATING_BURST_COLORS = [
  "#FFFFFF",
  "#FF5CA8",
  "#FFE826",
  "#38F2FF",
] as const;

export function isReferenceStyleId(val: unknown): val is ReferenceStyleId {
  return (
    typeof val === "string" &&
    (REFERENCE_STYLES as readonly string[]).includes(val)
  );
}

export function mapEditingStyleToReferenceStyle(
  editingStyle?: string | null
): ReferenceStyleId {
  switch (editingStyle) {
    case "viral_reaction":
      return "viral_reaction_cut";
    case "streamer_split":
      return "streamer_split_pro";
    case "subject_spotlight":
      return "subject_spotlight";
    case "clean":
      return "clean_creator";
    default:
      return "none";
  }
}

export function applyReferenceStyleToSettings(
  current: RenderSettings,
  styleId: ReferenceStyleId,
  hasWebcam: boolean
): { captionTheme: CaptionTheme; renderSettings: RenderSettings } {
  const profile = REFERENCE_STYLE_PROFILES[styleId] ?? REFERENCE_STYLE_PROFILES.none;

  if (styleId === "none") {
    return {
      captionTheme: current.layoutMode === "stream_split" ? "BOLD" : "CLEAN",
      renderSettings: {
        ...DEFAULT_RENDER_SETTINGS,
        ...current,
        referenceStyle: "none",
      },
    };
  }

  let nextLayout = current.layoutMode;
  if (styleId === "viral_reaction_cut") {
    nextLayout = hasWebcam
      ? "stream_split"
      : current.streamLayout
        ? "subject_focus"
        : current.layoutMode;
  } else if (styleId === "streamer_split_pro" && current.streamLayout) {
    nextLayout = "stream_split";
  } else if (styleId === "subject_spotlight" && current.streamLayout) {
    nextLayout = "subject_focus";
  } else if (styleId === "clean_creator") {
    nextLayout = hasWebcam && current.layoutMode === "stream_split" ? "stream_split" : "single";
  }

  // Never cover webcam seam or main action in stream_split
  const nextCaptionPosition =
    nextLayout === "stream_split" ? "bottom" : profile.defaultCaptionPosition;

  const fallbackBeats =
    current.beatTimestampsSec && current.beatTimestampsSec.length > 0
      ? current.beatTimestampsSec
      : [
          ...(current.streamLayout?.trackingMetrics?.reactionPeakTimesSec ?? []),
          ...(current.streamLayout?.trackingMetrics?.sceneCutTimesSec ?? []),
        ]
          .sort((a, b) => a - b)
          .slice(0, 12);

  return {
    captionTheme: profile.defaultCaptionTheme,
    renderSettings: {
      ...DEFAULT_RENDER_SETTINGS,
      ...current,
      referenceStyle: styleId,
      layoutMode: nextLayout,
      captionPosition: nextCaptionPosition,
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#FFE826",
      captionFontScale: profile.captionFontScale,
      captionOutlineWidth: profile.captionOutlineWidth,
      captionBurstMode: profile.captionBurstMode,
      captionAlternateColors: profile.captionAlternateColors,
      captionSafeAreaInsetPct: profile.captionSafeAreaInsetPct,
      subjectEmphasis: profile.defaultSubjectEmphasis,
      punchZoomEnabled: profile.punchZoomEnabled,
      punchZoomIntensity: profile.punchZoomIntensity,
      impactFlashEnabled: profile.impactFlashEnabled,
      pacingCadence: profile.defaultPacingCadence,
      beatTimestampsSec: fallbackBeats,
      outputFps: profile.outputFps,
      transitionIn: styleId === "viral_reaction_cut" ? "none" : current.transitionIn,
      transitionOut: current.transitionOut,
    },
  };
}

export function resetAllVisualEffects(current: RenderSettings): RenderSettings {
  return {
    ...DEFAULT_RENDER_SETTINGS,
    ...current,
    referenceStyle: "none",
    captionFontScale: 1.0,
    captionOutlineWidth: 6,
    captionBurstMode: false,
    captionAlternateColors: false,
    captionSafeAreaInsetPct: 5,
    emphasisWords: [],
    transitionIn: "none",
    transitionOut: "none",
    subjectEmphasis: "none",
    punchZoomEnabled: false,
    punchZoomIntensity: 1.1,
    impactFlashEnabled: false,
    pacingCadence: "balanced",
    outputFps: 30,
    watermarkText: "",
  };
}
