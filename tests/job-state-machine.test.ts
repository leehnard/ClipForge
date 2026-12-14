import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertValidJobTransition,
  buildRenderIdempotencyKey,
  canRetryJobStatus,
  canTransitionJobStatus,
  hashRenderSettings,
  isTerminalJobStatus,
} from "@/lib/jobs/state-machine";
import { DEFAULT_RENDER_SETTINGS } from "@/lib/validation/clip";

describe("processing job state machine", () => {
  it("enforces valid lifecycle transitions and terminal SUCCEEDED immutability", () => {
    assert.equal(canTransitionJobStatus("QUEUED", "PROCESSING"), true);
    assert.equal(canTransitionJobStatus("PROCESSING", "SUCCEEDED"), true);
    assert.equal(canTransitionJobStatus("PROCESSING", "FAILED"), true);
    assert.equal(canTransitionJobStatus("FAILED", "QUEUED"), true);
    assert.equal(canTransitionJobStatus("CANCELLED", "QUEUED"), true);

    assert.equal(canTransitionJobStatus("SUCCEEDED", "QUEUED"), false);
    assert.equal(canTransitionJobStatus("SUCCEEDED", "FAILED"), false);
    assert.equal(canTransitionJobStatus("QUEUED", "SUCCEEDED"), false);

    assert.throws(() => assertValidJobTransition("SUCCEEDED", "PROCESSING"));
    assert.equal(isTerminalJobStatus("SUCCEEDED"), true);
    assert.equal(isTerminalJobStatus("PROCESSING"), false);
    assert.equal(canRetryJobStatus("FAILED"), true);
    assert.equal(canRetryJobStatus("SUCCEEDED"), false);
  });

  it("generates deterministic idempotency keys that change on edit changes", () => {
    const base = {
      candidateId: "cand_123",
      startSec: 12.5,
      endSec: 42.5,
      titleText: "My Highlight",
      captionTheme: "CLEAN" as const,
      cropMode: "CENTER" as const,
      customCropX: null,
      customCropY: null,
      customCropWidth: null,
      customCropHeight: null,
      normalizeAudio: true,
      captionsHash: "abc123",
    };

    const k1 = buildRenderIdempotencyKey(base);
    const k2 = buildRenderIdempotencyKey({ ...base });
    const kChangedTheme = buildRenderIdempotencyKey({
      ...base,
      captionTheme: "BOLD",
    });
    const kChangedRange = buildRenderIdempotencyKey({
      ...base,
      endSec: 43,
    });

    assert.equal(k1, k2);
    assert.notEqual(kChangedTheme, k1);
    assert.notEqual(kChangedRange, k1);
  });

  it("ignores captionShowSafeAreaGuides in hashRenderSettings and idempotency keys while reflecting real render changes", () => {
    const hashWithGuidesOff = hashRenderSettings({
      ...DEFAULT_RENDER_SETTINGS,
      captionShowSafeAreaGuides: false,
    });
    const hashWithGuidesOn = hashRenderSettings({
      ...DEFAULT_RENDER_SETTINGS,
      captionShowSafeAreaGuides: true,
    });
    const hashWithFontScaleChanged = hashRenderSettings({
      ...DEFAULT_RENDER_SETTINGS,
      captionFontScale: 1.2,
    });

    assert.equal(hashWithGuidesOff, hashWithGuidesOn);
    assert.notEqual(hashWithFontScaleChanged, hashWithGuidesOff);

    const baseInput = {
      candidateId: "cand_parity",
      startSec: 5,
      endSec: 25,
      titleText: "Parity Test",
      captionTheme: "CLEAN" as const,
      cropMode: "CENTER" as const,
      aspectRatio: "9:16",
      customCropX: null,
      customCropY: null,
      customCropWidth: null,
      customCropHeight: null,
      normalizeAudio: true,
      captionsHash: "cap_hash_1",
    };

    const keyOff = buildRenderIdempotencyKey({
      ...baseInput,
      renderSettingsHash: hashWithGuidesOff,
    });
    const keyOn = buildRenderIdempotencyKey({
      ...baseInput,
      renderSettingsHash: hashWithGuidesOn,
    });
    const keyChanged = buildRenderIdempotencyKey({
      ...baseInput,
      renderSettingsHash: hashWithFontScaleChanged,
    });

    assert.equal(keyOff, keyOn);
    assert.notEqual(keyChanged, keyOff);
  });
});
