import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractTranscriptExcerpt,
  validateAndGroundCandidates,
} from "@/lib/analysis/validator";
import type { TimelineSegment } from "@/lib/analysis/chunker";
import { validateClipEditConstraints } from "@/lib/validation/clip";
import {
  validateReferenceUrl,
  validateSubtitleDescriptor,
  validateUploadFileDescriptor,
} from "@/lib/validation/upload";

describe("upload & policy validation", () => {
  it("rejects upload without explicit ownership confirmation", () => {
    const res = validateUploadFileDescriptor({
      filename: "podcast.mp4",
      mimeType: "video/mp4",
      fileSizeBytes: 1024 * 1024,
      maxUploadSizeBytes: 500 * 1024 * 1024,
      ownershipConfirmed: false,
    });
    assert.equal(res.valid, false);
    if (!res.valid) {
      assert.ok(res.error.includes("I own this video"));
    }
  });

  it("rejects unsupported video extensions and oversized files", () => {
    const badExt = validateUploadFileDescriptor({
      filename: "archive.zip",
      mimeType: "application/zip",
      fileSizeBytes: 1024,
      maxUploadSizeBytes: 500 * 1024 * 1024,
      ownershipConfirmed: true,
    });
    assert.equal(badExt.valid, false);

    const tooBig = validateUploadFileDescriptor({
      filename: "huge.mp4",
      mimeType: "video/mp4",
      fileSizeBytes: 600 * 1024 * 1024,
      maxUploadSizeBytes: 500 * 1024 * 1024,
      ownershipConfirmed: true,
    });
    assert.equal(tooBig.valid, false);
  });

  it("accepts valid creator-owned MP4/MOV/WebM/MKV uploads and SRT/VTT sidecars", () => {
    const ok = validateUploadFileDescriptor({
      filename: "episode-12.mov",
      mimeType: "video/quicktime",
      fileSizeBytes: 12 * 1024 * 1024,
      maxUploadSizeBytes: 500 * 1024 * 1024,
      ownershipConfirmed: true,
    });
    assert.deepEqual(ok, { valid: true, extension: ".mov" });

    const sub = validateSubtitleDescriptor({
      filename: "captions.vtt",
      fileSizeBytes: 2048,
    });
    assert.deepEqual(sub, { valid: true, format: "vtt" });
  });

  it("validates optional referenceUrl as metadata-only http(s) URL", () => {
    assert.equal(validateReferenceUrl("").valid, true);
    assert.equal(validateReferenceUrl("https://youtube.com/watch?v=abc123").valid, true);
    assert.equal(validateReferenceUrl("javascript:alert(1)").valid, false);
  });
});

describe("clip edit constraints validation", () => {
  it("rejects inverted timestamps, durations below 3s, and end exceeding source video", () => {
    const inverted = validateClipEditConstraints(
      {
        startSec: 25,
        endSec: 20,
        titleText: "Bad range",
        captionTheme: "CLEAN",
        cropMode: "CENTER",
        normalizeAudio: true,
      },
      120
    );
    assert.equal(inverted.valid, false);

    const tooShort = validateClipEditConstraints(
      {
        startSec: 10,
        endSec: 11.5,
        titleText: "Too short",
        captionTheme: "CLEAN",
        cropMode: "CENTER",
        normalizeAudio: true,
      },
      120
    );
    assert.equal(tooShort.valid, false);

    const pastEnd = validateClipEditConstraints(
      {
        startSec: 100,
        endSec: 125,
        titleText: "Overrun",
        captionTheme: "BOLD",
        cropMode: "LEFT",
        normalizeAudio: false,
      },
      120
    );
    assert.equal(pastEnd.valid, false);
  });

  it("validates CUSTOM crop bounds and produces advisory duration warnings cleanly", () => {
    const badCrop = validateClipEditConstraints(
      {
        startSec: 10,
        endSec: 30,
        titleText: "Out of bounds crop",
        captionTheme: "CLEAN",
        cropMode: "CUSTOM",
        customCropX: 0.7,
        customCropY: 0,
        customCropWidth: 0.5,
        customCropHeight: 1,
        normalizeAudio: true,
      },
      120
    );
    assert.equal(badCrop.valid, false);

    const shortWarn = validateClipEditConstraints(
      {
        startSec: 10,
        endSec: 18,
        titleText: "Short highlight",
        captionTheme: "BOLD",
        cropMode: "RIGHT",
        normalizeAudio: true,
      },
      120
    );
    assert.equal(shortWarn.valid, true);
    assert.ok(shortWarn.warnings.length > 0);
  });
});

describe("AI candidate transcript grounding & deduplication", () => {
  const segments: TimelineSegment[] = [
    {
      segmentIndex: 0,
      startSec: 0,
      endSec: 12,
      text: "Here is the exact mistake almost every solo creator makes.",
    },
    {
      segmentIndex: 1,
      startSec: 12,
      endSec: 26,
      text: "You spend three hours color grading when audio pacing retains viewers.",
    },
    {
      segmentIndex: 2,
      startSec: 40,
      endSec: 64,
      text: "Wait, let me prove why twenty-five seconds beats sixty every time.",
    },
  ];

  it("grounds excerpts strictly from persisted segments and drops hallucinated ranges", () => {
    const excerpt = extractTranscriptExcerpt(segments, 0, 26);
    assert.ok(excerpt.includes("exact mistake"));
    assert.ok(excerpt.includes("audio pacing retains viewers"));

    const validated = validateAndGroundCandidates(
      [
        {
          title: "The Retention Mistake",
          startSec: 0,
          endSec: 26,
          selectionReason: "Strong contrarian hook with specific retention lesson.",
          score: 92,
          tags: ["Hook", "Insight"],
          suggestedCropMode: "CENTER",
        },
        {
          title: "Hallucinated silent gap",
          startSec: 27,
          endSec: 39,
          selectionReason: "Empty interval with no transcript segments.",
          score: 99,
          tags: ["hook"],
          suggestedCropMode: "AUTO",
        },
        {
          title: "Near duplicate overlap",
          startSec: 1,
          endSec: 25,
          selectionReason: "Overlaps heavily with top candidate.",
          score: 75,
          tags: ["hook"],
          suggestedCropMode: "CENTER",
        },
        {
          title: "Why 25 Seconds Wins",
          startSec: 40,
          endSec: 64,
          selectionReason: "Clear takeaway with surprising comparison.",
          score: 88,
          tags: ["insight"],
          suggestedCropMode: "LEFT",
        },
      ],
      segments,
      { videoDurationSec: 90 }
    );

    assert.equal(validated.length, 2);
    assert.equal(validated[0].title, "The Retention Mistake");
    assert.deepEqual(validated[0].tags, ["hook", "insight"]);
    assert.equal(validated[1].title, "Why 25 Seconds Wins");
  });
});
