import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCaptionCues,
  escapeAssText,
  formatAssTimestamp,
  generateAssSubtitle,
  wrapCaptionLines,
} from "@/lib/captions/ass-generator";

describe("ASS caption formatting and generation", () => {
  it("formats ASS timestamps accurately to centiseconds", () => {
    assert.equal(formatAssTimestamp(0), "0:00:00.00");
    assert.equal(formatAssTimestamp(12.345), "0:00:12.35");
    assert.equal(formatAssTimestamp(3661.5), "1:01:01.50");
  });

  it("escapes ASS control characters and wraps multi-word captions cleanly", () => {
    assert.equal(
      escapeAssText("Wait {really}\\now\nline2"),
      "Wait \\{really\\}\\\\now\\Nline2"
    );
    const wrapped = wrapCaptionLines(
      "Audio clarity and pacing beat cinema lenses every single time",
      24
    );
    assert.ok(wrapped.includes("\\N"));
  });

  it("shifts cues relative to clip start and renders CLEAN and BOLD ASS themes", () => {
    const cues = buildCaptionCues(
      [
        { startSec: 8, endSec: 12, text: "Before and overlap" },
        { startSec: 12, endSec: 18, text: "Never open with hey guys welcome back." },
        { startSec: 25, endSec: 30, text: "Outside range" },
      ],
      10,
      20,
      "BOLD"
    );

    assert.equal(cues.length, 2);
    assert.equal(cues[0].startSec, 0);
    assert.equal(cues[0].endSec, 2);
    assert.equal(cues[1].startSec, 2);
    assert.equal(cues[1].endSec, 8);

    const cleanAss = generateAssSubtitle(cues, "CLEAN", "Clean Test");
    assert.ok(cleanAss.includes("PlayResX: 1080"));
    assert.ok(cleanAss.includes("PlayResY: 1920"));
    assert.ok(cleanAss.includes("BorderStyle, Outline"));
    assert.ok(cleanAss.includes("Dialogue: 0,0:00:00.00,0:00:02.00"));
    assert.ok(cleanAss.includes("Before and overlap"));

    const boldAss = generateAssSubtitle(cues, "BOLD", "Bold Test");
    assert.ok(boldAss.includes("&H0026E8FF"));
    assert.ok(boldAss.includes("\\N"));
    assert.ok(boldAss.replace(/\\N/g, " ").includes("NEVER OPEN WITH HEY GUYS"));
  });
});
