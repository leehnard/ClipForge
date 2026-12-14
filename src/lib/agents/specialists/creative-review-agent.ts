import { applyCaptionPreset, resolveShowCaptionBackground } from "@/lib/captions/caption-presets";
import type { CaptionCueOverride } from "@/lib/serializers";
import {
  DEFAULT_RENDER_SETTINGS,
  type CreativeSuggestion,
  type RenderSettings,
  type StreamLayoutConfig,
} from "@/lib/validation/clip";

const STOPWORDS = new Set([
  "about",
  "after",
  "again",
  "because",
  "before",
  "being",
  "between",
  "could",
  "every",
  "first",
  "going",
  "great",
  "never",
  "other",
  "really",
  "right",
  "should",
  "since",
  "still",
  "their",
  "there",
  "these",
  "thing",
  "think",
  "those",
  "through",
  "under",
  "where",
  "which",
  "while",
  "would",
]);

function extractTranscriptKeywords(
  cues: CaptionCueOverride[],
  fallbackText: string
): string[] {
  const combined =
    cues.length > 0 ? cues.map((c) => c.text).join(" ") : fallbackText;
  const counts = new Map<string, number>();
  for (const raw of combined.split(/\s+/)) {
    const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (clean.length < 4 || STOPWORDS.has(clean)) continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 3)
    .map(([word]) => word);
}

export interface CreativeReviewInput {
  candidateId: string;
  startSec: number;
  endSec: number;
  title: string;
  transcriptExcerpt: string;
  score: number;
  aspectRatio: string;
  cropMode: "AUTO" | "CENTER" | "LEFT" | "RIGHT" | "CUSTOM";
  captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD";
  normalizeAudio: boolean;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  renderSettings: RenderSettings;
  streamLayout?: StreamLayoutConfig | null;
  captionCues: CaptionCueOverride[];
  existingSuggestions?: CreativeSuggestion[];
}

export function runCreativeReviewForClip(
  input: CreativeReviewInput
): CreativeSuggestion[] {
  const now = new Date().toISOString();
  const rs: RenderSettings = { ...DEFAULT_RENDER_SETTINGS, ...input.renderSettings };
  const sl = rs.streamLayout ?? input.streamLayout ?? null;
  const hasRealWebcam = Boolean(
    sl?.webcamRect &&
      sl.webcamSide &&
      sl.webcamSide !== "custom" &&
      (sl.detectionConfidence ?? 0.5) >= 0.45
  );
  const durationSec = Math.max(0.5, input.endSec - input.startSec);
  const srcW = input.sourceWidth ?? 1280;
  const srcH = input.sourceHeight ?? 720;
  const isWideSource = srcW / Math.max(1, srcH) >= 1.35;

  const prevStatusById = new Map(
    (input.existingSuggestions ?? []).map((s) => [s.id, s.status])
  );

  const suggestions: CreativeSuggestion[] = [];
  const pushSuggestion = (item: Omit<CreativeSuggestion, "status" | "generatedAt">) => {
    const status = prevStatusById.get(item.id) ?? "pending";
    suggestions.push({
      ...item,
      status,
      generatedAt: now,
    });
  };

  // 1. Subject visibility & edge proximity review
  const subjectFrames = sl?.subjectTrack ?? [];
  const nearLeftEdge = subjectFrames.some(
    (f) => f.detected && f.subjectBox && f.subjectBox.x < 0.08
  );
  const nearRightEdge = subjectFrames.some(
    (f) =>
      f.detected &&
      f.subjectBox &&
      f.subjectBox.x + f.subjectBox.width > 0.92
  );
  const lowCoverage =
    sl?.trackingMetrics && sl.trackingMetrics.coverage95PctRate < 94;

  if (nearLeftEdge || nearRightEdge || lowCoverage) {
    const edgeSide = nearLeftEdge ? "left" : nearRightEdge ? "right" : "frame";
    pushSuggestion({
      id: `${input.candidateId}-framing-edge`,
      category: "framing",
      title: `Re-center subject near ${edgeSide} boundary`,
      detected: `Subject tracking shows key movement hugging the ${edgeSide} edge (${sl?.trackingMetrics?.coverage95PctRate?.toFixed(0) ?? 88}% 95%-in-frame rate).`,
      impactReason:
        "Subjects touching frame edges lose visual breathing room and risk UI icon overlap on Shorts/TikTok.",
      recommendation:
        nearLeftEdge
          ? "Shift crop pan slightly left (-10%) and enable Subject Focus auto-tracking."
          : nearRightEdge
            ? "Shift crop pan slightly right (+10%) and enable Subject Focus auto-tracking."
            : "Enable dynamic AI Subject Focus framing so action stays centered.",
      confidence: 0.9,
      priority: "high",
      patch: {
        cropMode: "AUTO",
        renderSettings: {
          layoutMode: hasRealWebcam ? "stream_split" : "subject_focus",
          ...(hasRealWebcam && sl ? { streamLayout: sl } : {}),
          reframeMode: "auto_track",
          cropPanX: nearLeftEdge ? -0.1 : nearRightEdge ? 0.1 : 0,
        },
      },
    });
  } else if (
    isWideSource &&
    rs.layoutMode === "single" &&
    input.cropMode === "CENTER" &&
    input.aspectRatio !== "16:9"
  ) {
    pushSuggestion({
      id: `${input.candidateId}-framing-dynamic`,
      category: "framing",
      title: "Switch static center crop to dynamic framing",
      detected: `Landscape source (${srcW}×${srcH}) is using a fixed center crop inside ${input.aspectRatio}.`,
      impactReason:
        "Fixed center crops miss off-center presenters or gameplay subjects on wide footage.",
      recommendation: hasRealWebcam
        ? "Switch to Stream Split (webcam top + tracked gameplay bottom)."
        : "Switch to Blur Backdrop or Subject Focus so nothing gets cut off.",
      confidence: 0.87,
      priority: "high",
      patch: {
        cropMode: "AUTO",
        renderSettings: {
          layoutMode: hasRealWebcam ? "stream_split" : "blur_backdrop",
          ...(hasRealWebcam && sl ? { streamLayout: sl } : {}),
          reframeMode: "auto_track",
        },
      },
    });
  }

  // 2. Streamer webcam prominence review
  if (rs.layoutMode === "stream_split" && sl) {
    const currentSplit = sl.splitRatio ?? 0.35;
    if (currentSplit < 0.38) {
      const bumped = Number(Math.min(0.45, currentSplit + 0.08).toFixed(2));
      pushSuggestion({
        id: `${input.candidateId}-webcam-size`,
        category: "webcam",
        title: "Increase streamer webcam prominence (+8–10%)",
        detected: `Upper webcam panel occupies ${Math.round(currentSplit * 100)}% of vertical height.`,
        impactReason:
          "Larger facial reactions in top-third split feeds improve scroll-stop retention on mobile.",
        recommendation: `Increase webcam split share to ${Math.round(bumped * 100)}% and prioritize face framing.`,
        confidence: 0.85,
        priority: "medium",
        patch: {
          renderSettings: {
            reframeMode: "face_priority",
            streamLayout: {
              ...sl,
              splitRatio: bumped,
            },
          },
        },
      });
    }
  }

  // 3. Caption background box & readability check
  const hasBox = resolveShowCaptionBackground(
    input.captionTheme,
    rs.showCaptionBackground
  );
  if (hasBox) {
    const cleanTextPreset = applyCaptionPreset("no_background", rs);
    pushSuggestion({
      id: `${input.candidateId}-caption-transparent`,
      category: "caption",
      title: "Use transparent text captions without background box",
      detected:
        "Captions currently render inside a solid background box over lower-frame visuals.",
      impactReason:
        "Box-free outlined creator captions cover less artwork/gameplay while staying crisp and high-contrast.",
      recommendation:
        "Turn Show Caption Background OFF and apply the No Background preset with crisp stroke + drop shadow.",
      confidence: 0.91,
      priority: "high",
      patch: {
        captionTheme: cleanTextPreset.captionTheme,
        renderSettings: {
          showCaptionBackground: false,
          captionPreset: "no_background",
          captionOutlineWidth: 7,
          captionShadowDepth: 3,
        },
      },
    });
  }

  // 4. Caption position occlusion check
  if (rs.layoutMode === "stream_split" && rs.captionPosition === "top") {
    pushSuggestion({
      id: `${input.candidateId}-caption-occlusion`,
      category: "caption",
      title: "Move captions below the webcam zone",
      detected: "Captions are pinned to Top while Stream Split webcam fills the top panel.",
      impactReason:
        "Top captions sit across the speaker's face or chin during split-screen playback.",
      recommendation: "Move captions to Bottom safe zone (7% margin).",
      confidence: 0.95,
      priority: "high",
      patch: {
        renderSettings: {
          captionPosition: "bottom",
          captionSafeAreaInsetPct: 7,
        },
      },
    });
  }

  // 5. Keyword emphasis extraction from actual clip cues
  if ((rs.emphasisWords?.length ?? 0) === 0 && input.captionCues.length > 0) {
    const keywords = extractTranscriptKeywords(
      input.captionCues,
      input.transcriptExcerpt
    );
    if (keywords.length > 0) {
      pushSuggestion({
        id: `${input.candidateId}-caption-keywords`,
        category: "caption",
        title: "Highlight spoken hook keywords in captions",
        detected: `Detected repeated/salient words (${keywords.join(", ")}) rendered in a single flat color.`,
        impactReason:
          "Highlighting key spoken terms anchors viewer eye fixation during fast-paced feeds.",
        recommendation: `Highlight [${keywords.join(", ")}] with accent pop color and burst pacing.`,
        confidence: 0.84,
        priority: "medium",
        patch: {
          renderSettings: {
            emphasisWords: keywords,
            captionBurstMode: true,
          },
        },
      });
    }
  }

  // 6. Opening pacing / slow start trim suggestion
  if (input.captionCues.length > 0 && durationSec >= 6.5) {
    const firstSpeechStart = input.captionCues[0].startSec;
    const deadLead = Number((firstSpeechStart - input.startSec).toFixed(2));
    if (deadLead >= 1.2 && durationSec - (deadLead - 0.35) >= 4.0) {
      const trimSec = Number(Math.min(2.0, deadLead - 0.35).toFixed(2));
      pushSuggestion({
        id: `${input.candidateId}-pacing-intro-trim`,
        category: "pacing",
        title: `Trim slow ${trimSec.toFixed(1)}s opening lead-in`,
        detected: `First spoken caption doesn't start until ${deadLead.toFixed(1)}s into this clip.`,
        impactReason:
          "Short-form retention drops sharpest in the first 1.5s when speech hasn't started.",
        recommendation: `Advance clip Start by ${trimSec.toFixed(1)}s so the opening line hits immediately.`,
        confidence: 0.88,
        priority: "high",
        patch: {
          startSec: Number((input.startSec + trimSec).toFixed(2)),
        },
      });
    }
  }

  // 7. Reaction moment punch-in zoom
  const peakCount = sl?.trackingMetrics?.reactionPeakTimesSec?.length ?? 0;
  if (
    !rs.punchZoomEnabled &&
    rs.cameraMotion === "none" &&
    (peakCount > 0 || input.score >= 65)
  ) {
    pushSuggestion({
      id: `${input.candidateId}-effects-punch-zoom`,
      category: "effects",
      title: "Add punch-in zoom on peak reaction moments",
      detected:
        peakCount > 0
          ? `Detected ${peakCount} high-energy visual/reaction peak(s) without camera emphasis.`
          : `High-scoring clip (${Math.round(input.score)}/100) currently has static camera framing.`,
      impactReason:
        "Subtle beat-timed punch-ins boost perceived pacing without cutting away from the subject.",
      recommendation:
        "Enable Camera Motion: Punch-In Zoom + Crisp Contrast polish.",
      confidence: 0.86,
      priority: "medium",
      patch: {
        renderSettings: {
          cameraMotion: "punch_zoom",
          punchZoomEnabled: true,
          punchZoomIntensity: 1.1,
          colorGradePreset:
            rs.colorGradePreset === "none" ? "vibrant_gaming" : rs.colorGradePreset,
        },
      },
    });
  }

  // 8. Audio polish recommendation
  if (!rs.voiceEnhancement) {
    pushSuggestion({
      id: `${input.candidateId}-audio-voice-clarity`,
      category: "audio",
      title: "Boost vocal clarity & loudness normalization",
      detected:
        "Speech presence EQ and dynamic compressor are currently disabled.",
      impactReason:
        "Mobile speakers lose quiet syllables beneath game audio or room noise unless speech is balanced.",
      recommendation:
        "Enable Voice Clarity (85Hz high-pass + 3kHz presence EQ + gentle compression).",
      confidence: 0.78,
      priority: "low",
      patch: {
        renderSettings: {
          voiceEnhancement: true,
        },
      },
    });
  }

  return suggestions;
}
