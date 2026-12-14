import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { resolveFfmpegPath, runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import {
  getCachedEncoderCapabilities,
  getEncoderCapabilities,
  getVideoEncoderArgs,
  resetEncoderCapabilitiesForTests,
  selectVideoEncoder,
  setEncoderCapabilitiesForTests,
  type EncoderCapabilities,
} from "@/lib/ffmpeg/encoders";
import { renderVerticalClip } from "@/lib/ffmpeg/render-clip";
import { getActiveProcessCount, isAbortError } from "@/lib/process-registry";

function makeFakeCapabilities(available: Partial<Record<"h264_nvenc" | "h264_amf" | "h264_qsv", boolean>>): EncoderCapabilities {
  return {
    checkedAt: new Date().toISOString(),
    ffmpegPath: "ffmpeg",
    preferredHardwareEncoder: available.h264_nvenc
      ? "h264_nvenc"
      : available.h264_amf
        ? "h264_amf"
        : available.h264_qsv
          ? "h264_qsv"
          : null,
    encoders: {
      h264_nvenc: {
        encoder: "h264_nvenc",
        available: Boolean(available.h264_nvenc),
        hardware: true,
        reason: available.h264_nvenc ? "available" : "no nvidia gpu",
      },
      h264_amf: {
        encoder: "h264_amf",
        available: Boolean(available.h264_amf),
        hardware: true,
        reason: available.h264_amf ? "available" : "no amd gpu",
      },
      h264_qsv: {
        encoder: "h264_qsv",
        available: Boolean(available.h264_qsv),
        hardware: true,
        reason: available.h264_qsv ? "available" : "no intel qsv",
      },
      libx264: {
        encoder: "libx264",
        available: true,
        hardware: false,
        reason: "cpu fallback",
      },
    },
  };
}

describe("Windows GPU encoder probing, selection, and libx264 fallback", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-gpu-enc-test-${Date.now()}`);

  after(async () => {
    resetEncoderCapabilitiesForTests();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("probes real FFmpeg encoder capabilities once and caches the result", async () => {
    resetEncoderCapabilitiesForTests();
    assert.equal(getCachedEncoderCapabilities(), null);

    const caps1 = await getEncoderCapabilities();
    assert.equal(caps1.encoders.libx264.available, true);
    assert.equal(caps1.encoders.libx264.hardware, false);
    assert.ok(caps1.ffmpegPath.length > 0);
    assert.equal(typeof caps1.encoders.h264_nvenc.available, "boolean");
    assert.equal(typeof caps1.encoders.h264_amf.available, "boolean");
    assert.equal(typeof caps1.encoders.h264_qsv.available, "boolean");

    const caps2 = await getEncoderCapabilities();
    assert.strictEqual(caps1, caps2);
    assert.strictEqual(getCachedEncoderCapabilities(), caps1);
  });

  it("uses nv12 pixel format for h264_qsv and yuv420p for nvenc/amf/libx264", () => {
    assert.equal(getVideoEncoderArgs("h264_qsv").includes("nv12"), true);
    assert.equal(getVideoEncoderArgs("h264_nvenc").includes("yuv420p"), true);
    assert.equal(getVideoEncoderArgs("h264_amf").includes("yuv420p"), true);
    assert.equal(getVideoEncoderArgs("libx264").includes("yuv420p"), true);
  });

  it("selects preferred encoder according to mode and capabilities", () => {
    const allOff = makeFakeCapabilities({});
    assert.equal(selectVideoEncoder("auto", allOff).encoder, "libx264");
    const explicitMissing = selectVideoEncoder("h264_qsv", allOff);
    assert.equal(explicitMissing.encoder, "libx264");
    assert.match(explicitMissing.fallbackReason ?? "", /h264_qsv/);

    const amfAndQsv = makeFakeCapabilities({ h264_amf: true, h264_qsv: true });
    assert.equal(selectVideoEncoder("auto", amfAndQsv).encoder, "h264_amf");
    assert.equal(selectVideoEncoder("h264_qsv", amfAndQsv).encoder, "h264_qsv");
    assert.equal(selectVideoEncoder("libx264", amfAndQsv).encoder, "libx264");
  });

  it("automatically retries once with libx264 when a hardware encoder fails at render time, and never retries on AbortSignal", async () => {
    await fs.mkdir(tempRoot, { recursive: true });
    const ffmpegBin = resolveFfmpegPath();
    const sourcePath = path.join(tempRoot, "source.mp4");

    const gen = await runSpawnedProcess(ffmpegBin, [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=640x360:rate=30:duration=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      sourcePath,
    ]);
    assert.equal(gen.code, 0, `Fixture generation failed: ${gen.stderr}`);

    resetEncoderCapabilitiesForTests();
    const realCaps = await getEncoderCapabilities();
    const failingHwEncoder =
      (["h264_nvenc", "h264_amf", "h264_qsv"] as const).find(
        (enc) => !realCaps.encoders[enc].available
      ) ?? "h264_nvenc";

    // Force capability cache to report the failing hardware encoder as available so
    // renderVerticalClip actually attempts it with real FFmpeg and falls back to libx264.
    setEncoderCapabilitiesForTests({
      ...realCaps,
      preferredHardwareEncoder: failingHwEncoder,
      encoders: {
        ...realCaps.encoders,
        [failingHwEncoder]: {
          encoder: failingHwEncoder,
          available: true,
          hardware: true,
          reason: "forced for fallback test",
        },
      },
    });

    const outputPath = path.join(tempRoot, "fallback-out.mp4");
    const workDir = path.join(tempRoot, "work-fallback");

    if (!realCaps.encoders[failingHwEncoder].available) {
      const result = await renderVerticalClip({
        sourcePath,
        outputPath,
        workDir,
        startSec: 0,
        endSec: 1.5,
        captionTheme: "CLEAN",
        cropMode: "CENTER",
        normalizeAudio: false,
        captionSegments: [],
        videoEncoder: failingHwEncoder,
      });

      assert.equal(result.videoEncoderUsed, "libx264");
      assert.equal(result.usedHardwareFallback, true);
      assert.equal(result.metadata.videoCodec, "h264");
      assert.equal(result.metadata.width, 1080);
      assert.equal(result.metadata.height, 1920);
      assert.ok(result.fileSizeBytes > 1000);
    }

    // AbortSignal must NEVER fall back or retry
    const abortController = new AbortController();
    const abortedOutputPath = path.join(tempRoot, "aborted-out.mp4");
    const abortedWorkDir = path.join(tempRoot, "work-abort");

    abortController.abort();
    await assert.rejects(
      () =>
        renderVerticalClip({
          sourcePath,
          outputPath: abortedOutputPath,
          workDir: abortedWorkDir,
          startSec: 0,
          endSec: 1.5,
          captionTheme: "CLEAN",
          cropMode: "CENTER",
          normalizeAudio: false,
          captionSegments: [],
          videoEncoder: failingHwEncoder,
          signal: abortController.signal,
        }),
      (err) => isAbortError(err)
    );

    await assert.rejects(() => fs.stat(abortedOutputPath));
    assert.equal(getActiveProcessCount(), 0);
  });
});
