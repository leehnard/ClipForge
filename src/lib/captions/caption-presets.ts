import type {
  CaptionAnimationStyle,
  CaptionFontFamily,
  CaptionPresetId,
  RenderSettings,
} from "@/lib/validation/clip";

export interface CaptionStylePreset {
  id: CaptionPresetId;
  label: string;
  description: string;
  captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD";
  settings: {
    captionPreset: CaptionPresetId;
    showCaptionBackground: boolean;
    captionBackgroundColor: string;
    captionBackgroundOpacity: number;
    captionBackgroundRadius: number;
    captionBackgroundPadding: number;
    captionFontFamily: CaptionFontFamily;
    captionFontWeight: "normal" | "bold" | "black";
    captionPrimaryColor: string;
    captionHighlightColor: string;
    captionOutlineColor: string;
    captionOutlineWidth: number;
    captionShadowDepth: number;
    captionFontScale: number;
    captionLineSpacing: number;
    captionPosition: "bottom" | "center" | "top";
    captionBurstMode: boolean;
    captionAlternateColors: boolean;
    captionAnimation: CaptionAnimationStyle;
  };
}

export const CAPTION_PRESETS: readonly CaptionStylePreset[] = [
  {
    id: "clean_minimal",
    label: "Clean Minimal",
    description: "Soft dark pill plate behind crisp modern text.",
    captionTheme: "CLEAN",
    settings: {
      captionPreset: "clean_minimal",
      showCaptionBackground: true,
      captionBackgroundColor: "#0F172A",
      captionBackgroundOpacity: 0.72,
      captionBackgroundRadius: 10,
      captionBackgroundPadding: 10,
      captionFontFamily: "Segoe UI",
      captionFontWeight: "bold",
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#38BDF8",
      captionOutlineColor: "#000000",
      captionOutlineWidth: 4,
      captionShadowDepth: 2,
      captionFontScale: 0.96,
      captionLineSpacing: 1.15,
      captionPosition: "bottom",
      captionBurstMode: false,
      captionAlternateColors: false,
      captionAnimation: "fade",
    },
  },
  {
    id: "bold_creator",
    label: "Bold Creator",
    description: "No background box — thick outline with yellow punch emphasis.",
    captionTheme: "BOLD",
    settings: {
      captionPreset: "bold_creator",
      showCaptionBackground: false,
      captionBackgroundColor: "#000000",
      captionBackgroundOpacity: 0,
      captionBackgroundRadius: 8,
      captionBackgroundPadding: 8,
      captionFontFamily: "DejaVu Sans",
      captionFontWeight: "black",
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#FFE826",
      captionOutlineColor: "#000000",
      captionOutlineWidth: 7,
      captionShadowDepth: 3,
      captionFontScale: 1.12,
      captionLineSpacing: 1.12,
      captionPosition: "bottom",
      captionBurstMode: true,
      captionAlternateColors: false,
      captionAnimation: "pop",
    },
  },
  {
    id: "gaming_highlight",
    label: "Gaming Highlight",
    description: "High-impact arcade Impact typography with electric cyan/gold glow.",
    captionTheme: "BOLD",
    settings: {
      captionPreset: "gaming_highlight",
      showCaptionBackground: false,
      captionBackgroundColor: "#090D16",
      captionBackgroundOpacity: 0,
      captionBackgroundRadius: 8,
      captionBackgroundPadding: 8,
      captionFontFamily: "Impact",
      captionFontWeight: "black",
      captionPrimaryColor: "#F8FAFC",
      captionHighlightColor: "#22D3EE",
      captionOutlineColor: "#020617",
      captionOutlineWidth: 8,
      captionShadowDepth: 4,
      captionFontScale: 1.16,
      captionLineSpacing: 1.1,
      captionPosition: "bottom",
      captionBurstMode: true,
      captionAlternateColors: true,
      captionAnimation: "pop",
    },
  },
  {
    id: "tiktok_dynamic",
    label: "TikTok Dynamic",
    description: "Fast 2–4 word bursts with alternating pink/yellow creator pop.",
    captionTheme: "WORD_BY_WORD",
    settings: {
      captionPreset: "tiktok_dynamic",
      showCaptionBackground: false,
      captionBackgroundColor: "#000000",
      captionBackgroundOpacity: 0,
      captionBackgroundRadius: 8,
      captionBackgroundPadding: 8,
      captionFontFamily: "Bahnschrift",
      captionFontWeight: "black",
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#F43F5E",
      captionOutlineColor: "#000000",
      captionOutlineWidth: 7,
      captionShadowDepth: 3,
      captionFontScale: 1.1,
      captionLineSpacing: 1.12,
      captionPosition: "center",
      captionBurstMode: true,
      captionAlternateColors: true,
      captionAnimation: "slide_up",
    },
  },
  {
    id: "no_background",
    label: "No Background (Text Only)",
    description: "Pure transparent text with crisp stroke + drop shadow and zero plate.",
    captionTheme: "BOLD",
    settings: {
      captionPreset: "no_background",
      showCaptionBackground: false,
      captionBackgroundColor: "#000000",
      captionBackgroundOpacity: 0,
      captionBackgroundRadius: 0,
      captionBackgroundPadding: 4,
      captionFontFamily: "DejaVu Sans",
      captionFontWeight: "bold",
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#FACC15",
      captionOutlineColor: "#000000",
      captionOutlineWidth: 6,
      captionShadowDepth: 3,
      captionFontScale: 1.04,
      captionLineSpacing: 1.15,
      captionPosition: "bottom",
      captionBurstMode: false,
      captionAlternateColors: false,
      captionAnimation: "none",
    },
  },
  {
    id: "classic_subtitle",
    label: "Classic Subtitle",
    description: "Broadcast-style dark bar behind legible sentence captions.",
    captionTheme: "CLEAN",
    settings: {
      captionPreset: "classic_subtitle",
      showCaptionBackground: true,
      captionBackgroundColor: "#000000",
      captionBackgroundOpacity: 0.8,
      captionBackgroundRadius: 4,
      captionBackgroundPadding: 10,
      captionFontFamily: "Arial",
      captionFontWeight: "normal",
      captionPrimaryColor: "#F8FAFC",
      captionHighlightColor: "#FDE047",
      captionOutlineColor: "#000000",
      captionOutlineWidth: 2,
      captionShadowDepth: 1,
      captionFontScale: 0.92,
      captionLineSpacing: 1.25,
      captionPosition: "bottom",
      captionBurstMode: false,
      captionAlternateColors: false,
      captionAnimation: "none",
    },
  },
  {
    id: "karaoke_word_highlight",
    label: "Karaoke Word Highlight",
    description: "Sequential word-by-word color sweep timed to speech.",
    captionTheme: "WORD_BY_WORD",
    settings: {
      captionPreset: "karaoke_word_highlight",
      showCaptionBackground: false,
      captionBackgroundColor: "#0F172A",
      captionBackgroundOpacity: 0,
      captionBackgroundRadius: 8,
      captionBackgroundPadding: 6,
      captionFontFamily: "DejaVu Sans",
      captionFontWeight: "black",
      captionPrimaryColor: "#E2E8F0",
      captionHighlightColor: "#4ADE80",
      captionOutlineColor: "#020617",
      captionOutlineWidth: 7,
      captionShadowDepth: 3,
      captionFontScale: 1.08,
      captionLineSpacing: 1.15,
      captionPosition: "bottom",
      captionBurstMode: false,
      captionAlternateColors: false,
      captionAnimation: "karaoke",
    },
  },
] as const;

export function getCaptionPreset(id: CaptionPresetId): CaptionStylePreset {
  return (
    CAPTION_PRESETS.find((preset) => preset.id === id) ?? CAPTION_PRESETS[0]
  );
}

export function resolveShowCaptionBackground(
  captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD",
  showCaptionBackground: boolean | null | undefined
): boolean {
  if (typeof showCaptionBackground === "boolean") {
    return showCaptionBackground;
  }
  return captionTheme === "CLEAN";
}

export function applyCaptionPreset(
  presetId: CaptionPresetId,
  current: RenderSettings
): {
  captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD";
  renderSettings: RenderSettings;
} {
  const preset = getCaptionPreset(presetId);
  return {
    captionTheme: preset.captionTheme,
    renderSettings: {
      ...current,
      ...preset.settings,
    },
  };
}
