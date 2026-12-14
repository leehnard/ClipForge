import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { runPostRenderQc } from "@/lib/agents/specialists/quality-control-agent";
import {
  buildCaptionCues,
  generateAssSubtitle,
  hexToAssColor,
} from "@/lib/captions/ass-generator";
import { resolveFfmpegPath, runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import { computeCropRect } from "@/lib/ffmpeg/crop";
import { renderVerticalClip } from "@/lib/ffmpeg/render-clip";
import { extractVideoThumbnail } from "@/lib/ffmpeg/thumbnails";
import { LocalStorageAdapter } from "@/lib/storage/local-adapter";

describe("multi-aspect FFmpeg rendering, word-by-word captions, thumbnails & post-QC", () => {
  const rootDir = path.join(os.tmpdir(), `clipforge-multiaspect-${Date.now()}`);
  const storage = new LocalStorageAdapter(path.join(rootDir, "storage"));

  after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it("generates WORD_BY_WORD ASS dialogues and custom ASS colors accurately", () => {
    assert.equal(hexToAssColor("#FFE826"), "&H0026E8FF");
    const cues = buildCaptionCues(
      [{ startSec: 0, endSec: 4, text: "Audio clarity wins" }],
      0,
      4,
      "WORD_BY_WORD"
    );
    const ass = generateAssSubtitle(cues, "WORD_BY_WORD", "Word Pop", {
      playResX: 1080,
      playResY: 1080,
      position: "center",
      primaryColorHex: "#FFFFFF",
      highlightColorHex: "#FF5500",
    });
    assert.ok(ass.includes("PlayResX: 1080"));
    assert.ok(ass.includes("PlayResY: 1080"));
    assert.ok(ass.includes("&H000055FF"));
    const dialogueCount = ass.split("\n").filter((l) => l.startsWith("Dialogue:")).length;
    assert.equal(dialogueCount, 3);
  });

  it("computes exact target dimensions for 9:16, 1:1, 4:5, and 16:9", () => {
    const sq = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "CENTER",
      aspectRatio: "1:1",
    });
    assert.equal(sq.targetWidth, 1080);
    assert.equal(sq.targetHeight, 1080);

    const fourFive = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "AUTO",
      aspectRatio: "4:5",
    });
    assert.equal(fourFive.targetWidth, 1080);
    assert.equal(fourFive.targetHeight, 1350);

    const wide = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "CENTER",
      aspectRatio: "16:9",
    });
    assert.equal(wide.targetWidth, 1920);
    assert.equal(wide.targetHeight, 1080);
  });

  it(
    "renders 1:1 MP4 with WORD_BY_WORD captions + fade transitions, extracts thumbnail, and passes Post-Render QC",
    { timeout: 90_000 },
    async () => {
      await fs.mkdir(rootDir, { recursive: true });
      const sourcePath = path.join(rootDir, "src.mp4");
      const outPath = path.join(rootDir, "out-square.mp4");
      const thumbPath = path.join(rootDir, "thumb.jpg");

      const ffmpegBin = resolveFfmpegPath();
      const gen = await runSpawnedProcess(ffmpegBin, [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=8:size=1280x720:rate=30",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=8",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        sourcePath,
      ]);
      assert.equal(gen.code, 0, gen.stderr);

      const renderRes = await renderVerticalClip({
        sourcePath,
        outputPath: outPath,
        workDir: path.join(rootDir, "work"),
        startSec: 1,
        endSec: 6,
        captionTheme: "WORD_BY_WORD",
        cropMode: "CENTER",
        aspectRatio: "1:1",
        normalizeAudio: true,
        transitionIn: "fade",
        transitionOut: "fade",
        transitionDurationSec: 0.25,
        captionSegments: [
          { startSec: 1, endSec: 5.5, text: "Square render with fade transitions" },
        ],
        captionOptions: {
          position: "center",
          primaryColorHex: "#FFFFFF",
          highlightColorHex: "#FFE826",
        },
      });

      assert.equal(renderRes.metadata.width, 1080);
      assert.equal(renderRes.metadata.height, 1080);
      assert.equal(renderRes.metadata.hasVideo, true);
      assert.equal(renderRes.metadata.hasAudio, true);

      await extractVideoThumbnail(outPath, 1.5, thumbPath);
      const thumbStat = await fs.stat(thumbPath);
      assert.ok(thumbStat.size > 500);

      const subKey = "renders/test/sub.ass";
      await storage.putObject(subKey, renderRes.assContent, "text/plain");

      const qcPass = await runPostRenderQc({
        renderedFilePath: outPath,
        subtitleStorageKey: subKey,
        expectedAspectRatio: "1:1",
        expectedDurationSec: 5,
        expectedHasCaptions: true,
        storage,
      });
      assert.equal(qcPass.passed, true);

      const qcMismatch = await runPostRenderQc({
        renderedFilePath: outPath,
        subtitleStorageKey: subKey,
        expectedAspectRatio: "9:16",
        expectedDurationSec: 5,
        expectedHasCaptions: true,
        storage,
      });
      assert.equal(qcMismatch.passed, false);
      assert.ok(qcMismatch.issues.some((i) => i.code === "DIMENSION_MISMATCH"));
    }
  );
});
