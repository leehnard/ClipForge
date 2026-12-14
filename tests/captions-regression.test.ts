import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCaptionCues,
  generateAssSubtitle,
  splitCueIntoBursts,
} from "@/lib/captions/ass-generator";
import { isPlaceholderTranscriptSegments } from "@/lib/captions/transcript-status";
import { getEnv, resetEnvCache } from "@/lib/env";
import { getTranscriptRuntimeStatus } from "@/lib/providers/transcript/status";
import {
  applyReferenceStyleToSettings,
  resetAllVisualEffects,
} from "@/lib/styles/reference-styles";
import { DEFAULT_RENDER_SETTINGS } from "@/lib/validation/clip";

describe("Captions regression & honest ASR status checks", () => {
  it("preserves manually edited WORD_BY_WORD cue text even when stale wordTimings has matching word count", () => {
    const cues = buildCaptionCues(
      [
        {
          startSec: 0,
          endSec: 4,
          text: "Custom edited hook now",
          wordTimings: [
            { word: "Original", startSec: 0, endSec: 1 },
            { word: "old", startSec: 1, endSec: 2 },
            { word: "words", startSec: 2, endSec: 3 },
            { word: "here", startSec: 3, endSec: 4 },
          ],
        },
      ],
      0,
      4,
      "WORD_BY_WORD"
    );

    const ass = generateAssSubtitle(cues, "WORD_BY_WORD", "Edited Word Test", {
      layoutMode: "stream_split",
      splitRatio: 0.35,
      position: "top",
    });

    assert.ok(ass.includes("CUSTOM"));
    assert.ok(ass.includes("EDITED"));
    assert.ok(ass.includes("HOOK"));
    assert.ok(ass.includes("NOW"));
    assert.ok(!ass.includes("ORIGINAL"));
    assert.ok(!ass.includes("WORDS"));
  });

  it("identifies dev-local placeholder transcript segments vs real subtitles", () => {
    assert.equal(
      isPlaceholderTranscriptSegments([
        {
          provider: "dev-local",
          text: "Audio segment 1 (7.5s opening speech/activity window detected by FFmpeg; configure Gemini or Whisper or attach .srt/.vtt for verbatim ASR).",
        },
        {
          provider: "dev-local",
          text: "Audio segment 2 (7.5s active audio window from 7.5s to 15.0s; editable in Clip Editor).",
        },
      ]),
      true
    );

    assert.equal(
      isPlaceholderTranscriptSegments([
        {
          provider: "creator-subtitles",
          text: "Welcome back to today's gameplay stream!",
        },
      ]),
      false
    );
  });

  it("reports missing ASR configuration honestly without leaking secret values", () => {
    const prevProvider = process.env.TRANSCRIPT_PROVIDER;
    try {
      for (const provider of ["whisper-local", "dev"] as const) {
        process.env.TRANSCRIPT_PROVIDER = provider;
        resetEnvCache();
        assert.equal(getEnv().TRANSCRIPT_PROVIDER, provider);

        const status = getTranscriptRuntimeStatus();
        assert.equal(status.configuredProvider, provider);
        assert.equal(status.realAsrConfigured, false);
        assert.ok(status.missingEnvVars.length >= 1);
        assert.ok(status.guidance.includes("TRANSCRIPT_PROVIDER"));
        assert.equal(status.guidance.includes("sk-"), false);
      }
    } finally {
      if (prevProvider === undefined) delete process.env.TRANSCRIPT_PROVIDER;
      else process.env.TRANSCRIPT_PROVIDER = prevProvider;
      resetEnvCache();
    }
  });

  it("supports reference-guided burst captions, alternating colors, >=5% safe margins, custom watermark & style reset", () => {
    const bursts = splitCueIntoBursts(
      { startSec: 0, endSec: 3, text: "Watch this insane fast reaction right here now" },
      3,
      20
    );
    assert.ok(bursts.length >= 3);
    for (const b of bursts) {
      assert.ok(b.text.split(/\s+/).length <= 3);
    }

    const ass = generateAssSubtitle(
      [{ startSec: 0, endSec: 4, text: "Amazing fast cut hook right now" }],
      "BOLD",
      "Ref Burst Test",
      {
        playResX: 1080,
        playResY: 1920,
        position: "bottom",
        fontScale: 1.1,
        outlineWidth: 8,
        burstMode: true,
        alternateColors: true,
        safeAreaInsetPct: 6,
        watermarkText: "@CreatorBrand",
        watermarkPosition: "top-right",
        watermarkOpacity: 0.6,
        clipDurationSec: 4,
      }
    );

    assert.ok(ass.includes(",65,65,"));
    assert.ok(ass.includes("Style: Watermark,DejaVu Sans,30,"));
    assert.ok(ass.includes("@CreatorBrand"));
    assert.ok(ass.includes("\\c&H00A85CFF"));

    const styled = applyReferenceStyleToSettings(
      DEFAULT_RENDER_SETTINGS,
      "viral_reaction_cut",
      true
    );
    assert.equal(styled.renderSettings.referenceStyle, "viral_reaction_cut");
    assert.equal(styled.renderSettings.outputFps, 60);
    assert.equal(styled.renderSettings.captionBurstMode, true);
    assert.equal(styled.renderSettings.punchZoomEnabled, true);
    assert.equal(styled.renderSettings.layoutMode, "stream_split");
    assert.equal(styled.renderSettings.captionPosition, "bottom");

    const reset = resetAllVisualEffects({
      ...styled.renderSettings,
      watermarkText: "@TempHandle",
    });
    assert.equal(reset.referenceStyle, "none");
    assert.equal(reset.punchZoomEnabled, false);
    assert.equal(reset.impactFlashEnabled, false);
    assert.equal(reset.captionBurstMode, false);
    assert.equal(reset.watermarkText, "");
    assert.equal(reset.outputFps, 30);
    assert.equal(reset.layoutMode, "stream_split");
  });
});
