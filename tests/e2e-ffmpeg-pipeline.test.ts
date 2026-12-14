import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { analyzeTranscriptForClips } from "@/lib/analysis/clip-analyzer";
import { resolveFfmpegPath, runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import { extractAudioTrack } from "@/lib/ffmpeg/extract-audio";
import { probeMediaFile } from "@/lib/ffmpeg/probe";
import { renderVerticalClip } from "@/lib/ffmpeg/render-clip";
import { HeuristicClipAnalysisProvider } from "@/lib/providers/ai/heuristic-provider";
import { DevTranscriptProvider } from "@/lib/providers/transcript/dev-provider";

async function fileSha256(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

describe("end-to-end FFmpeg media pipeline", () => {
  const rootDir = path.join(os.tmpdir(), `clipforge-e2e-${Date.now()}`);

  after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it(
    "extracts audio, generates transcript & grounded candidates, and renders 1080x1920 H.264/AAC MP4 clips with burned-in captions",
    { timeout: 120_000 },
    async () => {
      await fs.mkdir(rootDir, { recursive: true });
      const sourcePath = path.join(rootDir, "source-16x9.mp4");
      const audioPath = path.join(rootDir, "extracted.mp3");

      // Generate a real 32-second 1280x720 H.264/AAC video with silence gaps
      const ffmpegBin = resolveFfmpegPath();
      const gen = await runSpawnedProcess(ffmpegBin, [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=32:size=1280x720:rate=30",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=32",
        "-af",
        "volume='if(between(t,10,11.2)+between(t,21,22.2),0,0.4)':eval=frame",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        sourcePath,
      ]);
      assert.equal(gen.code, 0, `Fixture generation failed: ${gen.stderr}`);

      const sourceHashBefore = await fileSha256(sourcePath);

      // 1. Probe source video
      const sourceMeta = await probeMediaFile(sourcePath);
      assert.equal(sourceMeta.width, 1280);
      assert.equal(sourceMeta.height, 720);
      assert.ok(sourceMeta.durationSec > 30);
      assert.equal(sourceMeta.hasVideo, true);
      assert.equal(sourceMeta.hasAudio, true);

      // 2. Extract audio track & run DevTranscriptProvider (both FFmpeg silence segmentation and SRT path)
      await extractAudioTrack(sourcePath, audioPath, sourceMeta);
      const audioStat = await fs.stat(audioPath);
      assert.ok(audioStat.size > 1000);

      const transcriptProvider = new DevTranscriptProvider();
      const silenceTranscript = await transcriptProvider.transcribe({
        audioFilePath: audioPath,
        durationSec: sourceMeta.durationSec,
        mimeType: "audio/mp3",
      });
      assert.ok(silenceTranscript.segments.length >= 3);

      const transcript = await transcriptProvider.transcribe({
        audioFilePath: audioPath,
        durationSec: sourceMeta.durationSec,
        mimeType: "audio/mp3",
        sidecarSubtitles: {
          format: "srt",
          content: `1
00:00:00,500 --> 00:00:08,500
Never start your short clip with hey guys welcome back!

2
00:00:09,000 --> 00:00:18,000
Here is the exact workflow rule that cut our editing time in half.

3
00:00:19,000 --> 00:00:29,000
Audio clarity and tight pacing beat cinema cameras every single time.
`,
        },
      });
      assert.equal(transcript.segments.length, 3);

      // 3. Analyze transcript with HeuristicClipAnalysisProvider + Grounding Validator
      const analysis = await analyzeTranscriptForClips(
        {
          projectId: "e2e-proj",
          projectTitle: "Creator Workflow Demo",
          videoDurationSec: sourceMeta.durationSec,
          segments: transcript.segments,
        },
        new HeuristicClipAnalysisProvider()
      );
      assert.ok(analysis.candidates.length >= 1);
      const chosen = analysis.candidates[0];
      assert.ok(chosen.score >= 0 && chosen.score <= 100);
      assert.ok(chosen.transcriptExcerpt.length > 10);

      const renderStart = chosen.startSec;
      const renderEnd = Math.min(sourceMeta.durationSec, renderStart + 8);
      const expectedDur = renderEnd - renderStart;

      // 4. Render 9:16 MP4 with CLEAN caption theme + audio normalization ON
      const cleanOutPath = path.join(rootDir, "out-clean.mp4");
      const cleanResult = await renderVerticalClip({
        sourcePath,
        outputPath: cleanOutPath,
        workDir: path.join(rootDir, "work-clean"),
        startSec: renderStart,
        endSec: renderEnd,
        captionTheme: "CLEAN",
        cropMode: "CENTER",
        normalizeAudio: true,
        captionSegments: transcript.segments,
        clipTitle: chosen.title,
      });

      assert.equal(cleanResult.metadata.width, 1080);
      assert.equal(cleanResult.metadata.height, 1920);
      assert.equal(cleanResult.metadata.videoCodec, "h264");
      assert.equal(cleanResult.metadata.audioCodec, "aac");
      assert.ok(Math.abs(cleanResult.metadata.durationSec - expectedDur) < 0.5);
      assert.ok(cleanResult.assContent.includes("Dialogue: 0,"));
      assert.ok(cleanResult.fileSizeBytes > 10_000);

      // 5. Render 9:16 MP4 with BOLD caption theme + LEFT crop + audio normalization OFF
      const boldOutPath = path.join(rootDir, "out-bold.mp4");
      const boldResult = await renderVerticalClip({
        sourcePath,
        outputPath: boldOutPath,
        workDir: path.join(rootDir, "work-bold"),
        startSec: renderStart,
        endSec: renderEnd,
        captionTheme: "BOLD",
        cropMode: "LEFT",
        normalizeAudio: false,
        captionSegments: transcript.segments,
        clipTitle: chosen.title,
      });

      assert.equal(boldResult.metadata.width, 1080);
      assert.equal(boldResult.metadata.height, 1920);
      assert.equal(boldResult.metadata.videoCodec, "h264");
      assert.equal(boldResult.metadata.audioCodec, "aac");
      assert.ok(
        boldResult.assContent.replace(/\\N/g, " ").includes("NEVER START YOUR SHORT CLIP")
      );

      // 6. Verify original source media stayed completely untouched
      const sourceHashAfter = await fileSha256(sourcePath);
      assert.equal(sourceHashAfter, sourceHashBefore);
    }
  );
});
