import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { resolveFfmpegPath } from "@/lib/ffmpeg/binaries";
import {
  buildBlurBackdropFilterComplex,
  buildGameplayXExpression,
  buildStreamSplitFilterComplex,
  buildSubjectFocusFilterComplex,
} from "@/lib/ffmpeg/crop";
import {
  computeAreaInsideCropPct,
  detectStreamLayoutForClip,
} from "@/lib/ffmpeg/stream-layout-detector";
import {
  DEFAULT_RENDER_SETTINGS,
  validateClipEditConstraints,
} from "@/lib/validation/clip";

describe("Streaming / Gameplay Split Layout & Tracking", () => {
  const tmpDirPromise = fs.mkdtemp(path.join(os.tmpdir(), "cf-stream-unit-"));

  after(async () => {
    const dir = await tmpDirPromise;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("generates even-dimension FFmpeg split-screen filter_complex with dynamic gameplay tracking", () => {
    const xExpr = buildGameplayXExpression(
      [
        { tSec: 0, x: 0.1 },
        { tSec: 5, x: 0.45 },
      ],
      1280,
      622,
      320
    );
    assert.ok(xExpr.includes("if(lt(t,"));
    assert.ok(xExpr.includes("clip("));

    const split = buildStreamSplitFilterComplex({
      srcWidth: 1280,
      srcHeight: 720,
      aspectRatio: "9:16",
      streamLayout: {
        webcamRect: { x: 0, y: 0.36, width: 0.22, height: 0.28 },
        gameplayRect: { x: 0.25, y: 0, width: 0.486, height: 1 },
        splitRatio: 0.35,
        autoTrackGameplay: true,
        gameplayTrack: [
          { tSec: 0, x: 0.15 },
          { tSec: 6, x: 0.48 },
        ],
        subjectTrack: [],
        trackingMetrics: null,
        webcamSide: "left",
      },
      assFilename: "captions.ass",
    });

    assert.equal(split.targetWidth, 1080);
    assert.equal(split.targetHeight, 1920);
    assert.equal(split.topHeight + split.bottomHeight, 1920);
    assert.equal(split.topHeight % 2, 0);
    assert.equal(split.bottomHeight % 2, 0);
    assert.ok(split.filterComplex.includes("[0:v]split=2[vcam][vgame]"));
    assert.ok(split.filterComplex.includes("vstack=inputs=2"));
    assert.ok(split.filterComplex.includes("ass=captions.ass"));
  });

  it("validates stream_split layout bounds and rejects out-of-range coordinates", () => {
    const valid = validateClipEditConstraints(
      {
        startSec: 0,
        endSec: 20,
        titleText: "Valid Stream Split",
        captionTheme: "BOLD",
        cropMode: "AUTO",
        aspectRatio: "9:16",
        normalizeAudio: true,
        renderSettings: {
          ...DEFAULT_RENDER_SETTINGS,
          captionPosition: "bottom",
          captionPrimaryColor: "#FFFFFF",
          captionHighlightColor: "#FFE826",
          emphasisWords: [],
          transitionIn: "none",
          transitionOut: "none",
          transitionDurationSec: 0.25,
          layoutMode: "stream_split",
          streamLayout: {
            webcamRect: { x: 0, y: 0.36, width: 0.22, height: 0.26 },
            gameplayRect: { x: 0.25, y: 0, width: 0.49, height: 1 },
            splitRatio: 0.35,
            autoTrackGameplay: true,
            gameplayTrack: [],
            subjectTrack: [],
            trackingMetrics: null,
            webcamSide: "left",
          },
        },
      },
      60
    );
    assert.equal(valid.valid, true);

    const invalid = validateClipEditConstraints(
      {
        startSec: 0,
        endSec: 20,
        titleText: "Out of bounds Stream Split",
        captionTheme: "BOLD",
        cropMode: "AUTO",
        aspectRatio: "9:16",
        normalizeAudio: true,
        renderSettings: {
          ...DEFAULT_RENDER_SETTINGS,
          captionPosition: "bottom",
          captionPrimaryColor: "#FFFFFF",
          captionHighlightColor: "#FFE826",
          emphasisWords: [],
          transitionIn: "none",
          transitionOut: "none",
          transitionDurationSec: 0.25,
          layoutMode: "stream_split",
          streamLayout: {
            webcamRect: { x: 0.85, y: 0.36, width: 0.25, height: 0.26 },
            gameplayRect: { x: 0.25, y: 0, width: 0.49, height: 1 },
            splitRatio: 0.35,
            autoTrackGameplay: true,
            gameplayTrack: [],
            subjectTrack: [],
            trackingMetrics: null,
            webcamSide: "right",
          },
        },
      },
      60
    );
    assert.equal(invalid.valid, false);
  });

  it("detects left webcam overlay + tracks off-center gameplay on streaming video and avoids false positive on testsrc2", async () => {
    const tmpDir = await tmpDirPromise;
    const ffmpeg = resolveFfmpegPath();

    const plainPath = path.join(tmpDir, "plain-testsrc2.mp4");
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=1280x720:rate=30:duration=8",
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-pix_fmt",
        "yuv420p",
        plainPath,
      ],
      { stdio: "pipe" }
    );

    const plainDet = await detectStreamLayoutForClip({
      videoPath: plainPath,
      srcWidth: 1280,
      srcHeight: 720,
      totalDurationSec: 8,
      startSec: 0,
      endSec: 8,
      aspectRatio: "9:16",
    });
    assert.equal(plainDet.isStreamingLayout, false);

    const streamPath = path.join(tmpDir, "synthetic-stream.mp4");
    const fc = [
      "color=c=#183a24:s=1280x720:d=4:r=30[g0]",
      "color=c=#282140:s=1280x720:d=4:r=30[g1]",
      "color=c=#183a3f:s=1280x720:d=4:r=30[g2]",
      "[g0][g1][g2]concat=n=3:v=1:a=0[bg]",
      "color=c=#ff2e93:s=120x170:d=12:r=30[char0]",
      "[char0]drawbox=x=30:y=25:w=60:h=60:color=#ffe826:t=fill[char]",
      "[bg][char]overlay=x='320+(t/12)*660':y=220[game]",
      "color=c=#4a7bb7:s=280x190:d=12:r=30[cam0]",
      "[cam0]drawbox=x=12:y=12:w=256:h=166:color=#6ea0db:t=fill[cambg]",
      "color=c=#e8a87c:s=86x100:d=12:r=30[face]",
      "[cambg][face]overlay=x='95+24*sin(t*3)':y='42+14*cos(t*4)'[cam]",
      "[game][cam]overlay=x=0:y=270[out]",
    ].join(";");
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-filter_complex",
        fc,
        "-map",
        "[out]",
        "-t",
        "12",
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-pix_fmt",
        "yuv420p",
        streamPath,
      ],
      { stdio: "pipe" }
    );

    const streamDet = await detectStreamLayoutForClip({
      videoPath: streamPath,
      srcWidth: 1280,
      srcHeight: 720,
      totalDurationSec: 12,
      startSec: 0,
      endSec: 12,
      aspectRatio: "9:16",
    });
    assert.equal(streamDet.isStreamingLayout, true);
    assert.equal(streamDet.webcamSide, "left");
    assert.ok(streamDet.webcamRect.x <= 0.08);
    assert.ok(streamDet.webcamRect.y >= 0.3 && streamDet.webcamRect.y <= 0.5);
    assert.ok(streamDet.gameplayTrack.length >= 30);
    assert.ok(
      streamDet.gameplayTrack[streamDet.gameplayTrack.length - 1].x >
        streamDet.gameplayTrack[0].x + 0.12
    );

    // Concrete acceptance checks across >= 30 evaluated frames:
    assert.ok(streamDet.trackingMetrics.evaluatedFrames >= 30);
    assert.ok(streamDet.trackingMetrics.recallPct >= 90);
    assert.ok(streamDet.trackingMetrics.coverage95PctRate >= 95);
    assert.ok(streamDet.trackingMetrics.maxTrackingGapSec <= 1.0);

    // Verify true ground-truth character bbox (x=(320+(t/12)*660)/1280, w=120/1280, y=220/720, h=170/720)
    // has >= 95% area inside applied gameplay crop on >= 95% of evaluated frames
    let gtInside95Count = 0;
    for (const sf of streamDet.subjectTrack) {
      const gtBox = {
        x: (320 + (sf.tSec / 12) * 660) / 1280,
        y: 220 / 720,
        width: 120 / 1280,
        height: 170 / 720,
      };
      const covPct = computeAreaInsideCropPct(gtBox, sf.cropBox);
      if (covPct >= 95) gtInside95Count++;
    }
    assert.ok(gtInside95Count / streamDet.subjectTrack.length >= 0.95);

    // Execute all new FFmpeg layouts + reference effects (punch zoom, vignette, flash, 60fps) cleanly
    const splitPlan = buildStreamSplitFilterComplex({
      srcWidth: 1280,
      srcHeight: 720,
      aspectRatio: "9:16",
      streamLayout: streamDet.suggestedStreamLayout!,
      durationSec: 4,
      punchZoomEnabled: true,
      punchZoomIntensity: 1.12,
      subjectEmphasis: "vignette_pop",
      impactFlashEnabled: true,
      beatTimestampsSec: [1.0, 2.8],
      outputFps: 60,
    });
    const splitOut = path.join(tmpDir, "out-split60.mp4");
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i",
        streamPath,
        "-t",
        "4",
        "-filter_complex",
        splitPlan.filterComplex,
        "-map",
        splitPlan.videoMapLabel,
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "60",
        splitOut,
      ],
      { stdio: "pipe" }
    );

    const focusPlan = buildSubjectFocusFilterComplex({
      srcWidth: 1280,
      srcHeight: 720,
      aspectRatio: "9:16",
      cropMode: "AUTO",
      streamLayout: streamDet.suggestedStreamLayout,
      durationSec: 3,
      subjectEmphasis: "crisp_contrast",
      punchZoomEnabled: true,
      outputFps: 30,
    });
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i",
        streamPath,
        "-t",
        "3",
        "-filter_complex",
        focusPlan.filterComplex,
        "-map",
        focusPlan.videoMapLabel,
        "-f",
        "null",
        "-",
      ],
      { stdio: "pipe" }
    );

    const blurPlan = buildBlurBackdropFilterComplex({
      srcWidth: 1280,
      srcHeight: 720,
      aspectRatio: "9:16",
      cropMode: "AUTO",
      durationSec: 3,
      outputFps: 30,
    });
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i",
        streamPath,
        "-t",
        "3",
        "-filter_complex",
        blurPlan.filterComplex,
        "-map",
        blurPlan.videoMapLabel,
        "-f",
        "null",
        "-",
      ],
      { stdio: "pipe" }
    );
  });
});
