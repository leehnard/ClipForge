import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateAssSubtitle } from "@/lib/captions/ass-generator";
import {
  applyCaptionPreset,
  CAPTION_PRESETS,
  resolveShowCaptionBackground,
} from "@/lib/captions/caption-presets";
import {
  appendTransitionAndSpeedFilters,
  buildCameraMotionFilter,
  buildVisualEffectsChain,
  computeCropRect,
  resolveAspectRatioDimensions,
} from "@/lib/ffmpeg/crop";
import { runCreativeReviewForClip } from "@/lib/agents/specialists/creative-review-agent";
import { generateSocialCaptionsForClip } from "@/lib/agents/specialists/social-caption-agent";
import {
  DEFAULT_RENDER_SETTINGS,
  SOCIAL_CAPTION_STYLES,
  SOCIAL_PLATFORMS,
} from "@/lib/validation/clip";

describe("Creative Studio — Caption Presets & ASS Background Toggle", () => {
  it("provides all 7 caption presets and toggles ASS BorderStyle cleanly", () => {
    assert.equal(CAPTION_PRESETS.length, 7);
    assert.equal(resolveShowCaptionBackground("CLEAN", null), true);
    assert.equal(resolveShowCaptionBackground("BOLD", null), false);
    assert.equal(resolveShowCaptionBackground("CLEAN", false), false);
    assert.equal(resolveShowCaptionBackground("BOLD", true), true);

    const noBg = applyCaptionPreset("no_background", DEFAULT_RENDER_SETTINGS);
    assert.equal(noBg.renderSettings.showCaptionBackground, false);

    const cues = [{ startSec: 1, endSec: 3, text: "Clutch defense right there" }];
    const assNoBox = generateAssSubtitle(cues, "CLEAN", "No Box Test", {
      showBackground: false,
      fontFamily: "Impact",
      fontWeight: "black",
      outlineColorHex: "#112233",
      outlineWidth: 7,
      shadowDepth: 4,
      animationStyle: "pop",
    });
    assert.ok(assNoBox.includes(",Impact,"));
    assert.ok(assNoBox.includes(",1,7,4,")); // BorderStyle=1, Outline=7, Shadow=4
    assert.ok(assNoBox.includes("\\fscx92\\fscy92"));

    const assWithBox = generateAssSubtitle(cues, "BOLD", "With Box Test", {
      showBackground: true,
      backgroundColorHex: "#1E293B",
      backgroundOpacity: 0.8,
      backgroundPadding: 12,
      animationStyle: "karaoke",
      playbackSpeed: 0.5,
    });
    assert.ok(assWithBox.includes(",3,12,")); // BorderStyle=3, Outline=12
    assert.ok(assWithBox.includes("Dialogue: 0,0:00:02.00,0:00:06.00")); // 2x stretched from 1..3s
    assert.ok(assWithBox.includes("{\\k"));
  });
});

describe("Creative Studio — Aspect Ratios, Interactive Zoom/Pan & Effects", () => {
  it("resolves 3:4 and custom dimensions and applies zoom/pan crops", () => {
    const p34 = resolveAspectRatioDimensions("3:4");
    assert.equal(p34.width, 1080);
    assert.equal(p34.height, 1440);

    const custom = resolveAspectRatioDimensions("custom", {
      width: 721,
      height: 1281,
    });
    assert.equal(custom.width, 720);
    assert.equal(custom.height, 1280);

    const baseRect = computeCropRect({
      srcWidth: 1920,
      srcHeight: 1080,
      cropMode: "CENTER",
      aspectRatio: "9:16",
    });
    const zoomedRect = computeCropRect({
      srcWidth: 1920,
      srcHeight: 1080,
      cropMode: "CENTER",
      aspectRatio: "9:16",
      cropZoom: 2,
      cropPanX: 0.2,
    });
    assert.ok(zoomedRect.cropW < baseRect.cropW);
    assert.ok(zoomedRect.cropH < baseRect.cropH);
    assert.ok(zoomedRect.cropX > baseRect.cropX);
  });

  it("builds FFmpeg motion, grading, noise/blur, and speed transition chains", () => {
    const camFilter = buildCameraMotionFilter({
      cameraMotion: "smooth_zoom_in",
      outW: 1080,
      outH: 1920,
      fps: 30,
      durationSec: 12,
    });
    assert.ok(camFilter.includes("zoompan="));

    const vfx = buildVisualEffectsChain({
      colorGradePreset: "cinematic",
      contrast: 1.15,
      vignetteStrength: 0.5,
      filmGrainStrength: 0.5,
      motionBlurEnabled: true,
    });
    assert.ok(vfx.some((f) => f.includes("colorbalance=")));
    assert.ok(vfx.some((f) => f.includes("vignette=")));
    assert.ok(vfx.some((f) => f.includes("noise=alls=")));
    assert.ok(vfx.some((f) => f.includes("tmix=")));

    const post: string[] = [];
    appendTransitionAndSpeedFilters(post, {
      playbackSpeed: 0.5,
      transitionStyle: "flash",
      durationSec: 10,
    });
    assert.ok(post.some((f) => f.includes("setpts=2.0000*PTS")));
    assert.ok(post.some((f) => f.includes("brightness=0.35")));
  });
});

describe("Creative Studio — AI Creative Review & Social Captions", () => {
  it("generates clip-grounded suggestions without overwriting dismissed status", () => {
    const suggestions = runCreativeReviewForClip({
      candidateId: "cand-1",
      startSec: 10,
      endSec: 25,
      title: "Clutch Victory Round",
      transcriptExcerpt: "Wait until that insane clutch shot hit the barrier!",
      score: 88,
      aspectRatio: "9:16",
      cropMode: "CENTER",
      captionTheme: "CLEAN",
      normalizeAudio: true,
      sourceWidth: 1920,
      sourceHeight: 1080,
      renderSettings: {
        ...DEFAULT_RENDER_SETTINGS,
        layoutMode: "stream_split",
        captionPosition: "top",
        showCaptionBackground: true,
        streamLayout: {
          webcamRect: { x: 0.02, y: 0.3, width: 0.22, height: 0.28 },
          gameplayRect: { x: 0.25, y: 0, width: 0.45, height: 1 },
          splitRatio: 0.32,
          autoTrackGameplay: true,
          gameplayTrack: [],
          subjectTrack: [
            {
              tSec: 1,
              detected: true,
              confidence: 0.9,
              subjectBox: { x: 0.02, y: 0.4, width: 0.2, height: 0.4 },
              cropBox: { x: 0.1, y: 0, width: 0.45, height: 1 },
              subjectAreaInsideCropPct: 86,
            },
          ],
          trackingMetrics: {
            evaluatedFrames: 10,
            detectedFrames: 9,
            recallPct: 90,
            avgConfidence: 0.85,
            framesWith95PctCoverage: 7,
            coverage95PctRate: 70,
            maxTrackingGapSec: 0,
            sceneCutTimesSec: [4],
            reactionPeakTimesSec: [6],
            detectorType: "saliency-motion-color-heuristic",
          },
          webcamSide: "left",
        },
      },
      captionCues: [
        {
          id: "c1",
          startSec: 11.8,
          endSec: 16,
          text: "No way that barrier clutch landed right there",
        },
      ],
    });

    assert.ok(suggestions.some((s) => s.category === "framing"));
    assert.ok(suggestions.some((s) => s.category === "webcam"));
    assert.ok(suggestions.some((s) => s.id.includes("caption-transparent")));
    assert.ok(suggestions.some((s) => s.id.includes("caption-occlusion")));
    assert.ok(suggestions.some((s) => s.id.includes("pacing-intro-trim")));
    assert.ok(suggestions.some((s) => s.category === "effects"));

    const regenerated = runCreativeReviewForClip({
      candidateId: "cand-1",
      startSec: 10,
      endSec: 25,
      title: "Clutch Victory Round",
      transcriptExcerpt: "Wait until that insane clutch shot hit the barrier!",
      score: 88,
      aspectRatio: "9:16",
      cropMode: "CENTER",
      captionTheme: "CLEAN",
      normalizeAudio: true,
      renderSettings: DEFAULT_RENDER_SETTINGS,
      captionCues: [
        {
          id: "c1",
          startSec: 11.8,
          endSec: 16,
          text: "No way that barrier clutch landed right there",
        },
      ],
      existingSuggestions: [
        { ...suggestions[0], status: "dismissed" },
      ],
    });
    const sameFirst = regenerated.find((s) => s.id === suggestions[0].id);
    if (sameFirst) {
      assert.equal(sameFirst.status, "dismissed");
    }

    // Non-streaming subject-focus clip (webcamSide === "custom") must NOT propose stream_split without a real webcam
    const nonStreamSuggestions = runCreativeReviewForClip({
      candidateId: "cand-nonstream",
      startSec: 2,
      endSec: 15,
      title: "Standard Landscape Clip",
      transcriptExcerpt: "Action across the barrier lane",
      score: 75,
      aspectRatio: "9:16",
      cropMode: "AUTO",
      captionTheme: "CLEAN",
      normalizeAudio: true,
      sourceWidth: 1280,
      sourceHeight: 720,
      renderSettings: {
        ...DEFAULT_RENDER_SETTINGS,
        layoutMode: "subject_focus",
        streamLayout: null,
      },
      streamLayout: {
        webcamRect: { x: 0.01, y: 0.36, width: 0.24, height: 0.26 },
        gameplayRect: { x: 0.25, y: 0, width: 0.5, height: 1 },
        splitRatio: 0.35,
        autoTrackGameplay: true,
        gameplayTrack: [],
        subjectTrack: [
          {
            tSec: 1,
            detected: true,
            confidence: 0.9,
            subjectBox: { x: 0.02, y: 0.4, width: 0.2, height: 0.4 },
            cropBox: { x: 0.1, y: 0, width: 0.45, height: 1 },
            subjectAreaInsideCropPct: 86,
          },
        ],
        trackingMetrics: {
          evaluatedFrames: 10,
          detectedFrames: 9,
          recallPct: 90,
          avgConfidence: 0.85,
          framesWith95PctCoverage: 7,
          coverage95PctRate: 70,
          maxTrackingGapSec: 0,
          sceneCutTimesSec: [],
          reactionPeakTimesSec: [],
          detectorType: "saliency-motion-color-heuristic",
        },
        webcamSide: "custom",
        detectionConfidence: 0.3,
      },
      captionCues: [],
    });
    const edgeSug = nonStreamSuggestions.find((s) =>
      s.id.endsWith("-framing-edge")
    );
    assert.ok(edgeSug);
    assert.equal(edgeSug.patch.renderSettings?.layoutMode, "subject_focus");
  });

  it("generates social captions for all 9 styles & 4 platforms and strips emojis when disabled", () => {
    const bundleAll = generateSocialCaptionsForClip({
      title: "Boss Fight Clutch",
      transcriptExcerpt: "Watch me dodge the boss laser at 1 HP!",
      captionCues: [{ id: "1", startSec: 0, endSec: 3, text: "Dodge that laser at 1 HP!" }],
      tags: ["boss", "clutch"],
      durationSec: 18,
      isStreaming: true,
      platform: "tiktok",
      styles: [...SOCIAL_CAPTION_STYLES],
      includeEmojis: true,
      count: 9,
    });

    assert.equal(bundleAll.items.length, 9);
    for (const style of SOCIAL_CAPTION_STYLES) {
      assert.ok(
        bundleAll.items.some((item) => item.style === style),
        `Missing style ${style}`
      );
    }

    for (const platform of SOCIAL_PLATFORMS) {
      const noEmoji = generateSocialCaptionsForClip({
        title: "Boss Fight Clutch",
        transcriptExcerpt: "Dodge the boss laser at 1 HP!",
        captionCues: [],
        tags: ["gaming"],
        durationSec: 18,
        isStreaming: false,
        platform,
        styles: ["viral_hook", "minimal", "professional", "hype", "engagement"],
        includeEmojis: false,
        count: 5,
      });
      assert.equal(noEmoji.items.length, 5);
      for (const item of noEmoji.items) {
        assert.equal(
          /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(
            `${item.hookLine} ${item.shortCaption} ${item.longCaption}`
          ),
          false
        );
      }
    }
  });
});
