import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { generateAssSubtitle } from "@/lib/captions/ass-generator";
import { resetEnvCache } from "@/lib/env";
import { resetBinaryPathsCacheForTests } from "@/lib/ffmpeg/binaries";
import { resetPathsCacheForTests } from "@/lib/paths";
import {
  parseWhisperJsonOutput,
  WhisperLocalTranscriptProvider,
} from "@/lib/providers/transcript/whisper-local-provider";
import {
  deleteWhisperModel,
  downloadWhisperModel,
  findBestDownloadedWhisperModel,
  listWhisperModels,
  WHISPER_MODEL_CATALOG,
} from "@/lib/providers/transcript/whisper-models";
import { getTranscriptRuntimeStatusAsync } from "@/lib/providers/transcript/status";
import { updateRuntimeSettings } from "@/lib/settings/store";

describe("Offline Whisper ASR, cue mapping, and GGML model manager", () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `clipforge-whisper-test-${Date.now()}`
  );
  let seq = 0;

  const prevDataDir = process.env.CLIPFORGE_DATA_DIR;
  const prevWhisperBin = process.env.CLIPFORGE_WHISPER_BIN;
  const prevModelBase = process.env.CLIPFORGE_WHISPER_MODEL_BASE_URL;

  beforeEach(async () => {
    seq += 1;
    const dataDir = path.join(tempRoot, `run-${seq}`);
    await fsp.mkdir(dataDir, { recursive: true });
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    delete process.env.CLIPFORGE_WHISPER_BIN;
    delete process.env.CLIPFORGE_WHISPER_MODEL_BASE_URL;
    resetEnvCache();
    resetPathsCacheForTests();
    resetBinaryPathsCacheForTests();
  });

  after(async () => {
    if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
    else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
    if (prevWhisperBin === undefined) delete process.env.CLIPFORGE_WHISPER_BIN;
    else process.env.CLIPFORGE_WHISPER_BIN = prevWhisperBin;
    if (prevModelBase === undefined) {
      delete process.env.CLIPFORGE_WHISPER_MODEL_BASE_URL;
    } else {
      process.env.CLIPFORGE_WHISPER_MODEL_BASE_URL = prevModelBase;
    }
    resetEnvCache();
    resetPathsCacheForTests();
    resetBinaryPathsCacheForTests();
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it("parses whisper.cpp -ojf JSON tokens into word-level wordsJson and merges subwords cleanly", () => {
    const rawJson = {
      result: { language: "en" },
      transcription: [
        {
          timestamps: { from: "00:00:00,000", to: "00:00:02,500" },
          offsets: { from: 0, to: 2500 },
          text: "[_BEG_] ClipForge builds fast!",
          tokens: [
            { text: "[_BEG_]", offsets: { from: 0, to: 50 } },
            { text: " Clip", offsets: { from: 100, to: 400 } },
            { text: "Forge", offsets: { from: 400, to: 750 } },
            { text: " builds", offsets: { from: 800, to: 1300 } },
            { text: " fast", offsets: { from: 1350, to: 1900 } },
            { text: "!", offsets: { from: 1900, to: 1950 } },
          ],
        },
        {
          timestamps: { from: "00:00:02,600", to: "00:00:03,100" },
          offsets: { from: 2600, to: 3100 },
          text: "[BLANK_AUDIO]",
          tokens: [{ text: "[BLANK_AUDIO]", offsets: { from: 2600, to: 3100 } }],
        },
      ],
    };

    const segments = parseWhisperJsonOutput(rawJson, 10);
    assert.equal(segments.length, 1);
    assert.equal(segments[0].provider, "whisper-local");
    assert.equal(segments[0].text, "ClipForge builds fast!");
    assert.ok(Array.isArray(segments[0].words));
    assert.equal(segments[0].words!.length, 3);
    assert.deepEqual(
      segments[0].words!.map((w) => w.text),
      ["ClipForge", "builds", "fast!"]
    );
    assert.equal(segments[0].words![0].startSec, 0.1);
    assert.equal(segments[0].words![0].endSec, 0.75);

    const ass = generateAssSubtitle(
      [
        {
          startSec: segments[0].startSec,
          endSec: segments[0].endSec,
          text: segments[0].text,
          wordTimings: segments[0].words!.map((w) => ({
            word: w.text,
            startSec: w.startSec,
            endSec: w.endSec,
          })),
        },
      ],
      "WORD_BY_WORD",
      "Whisper Word Test",
      { playResX: 1080, playResY: 1920 }
    );
    assert.match(ass, /ClipForge/i);
    assert.match(ass, /fast!/i);
  });

  it("downloads, verifies SHA-256, caches, and deletes GGML models cleanly", async () => {
    const fakePayload = Buffer.from("ggml-tiny-synthetic-model-bytes-v1");
    const expectedSha = crypto
      .createHash("sha256")
      .update(fakePayload)
      .digest("hex");

    const srv = http.createServer((req, res) => {
      if (req.url === `/${WHISPER_MODEL_CATALOG.tiny.filename}`) {
        res.statusCode = 200;
        res.setHeader("Content-Length", String(fakePayload.length));
        res.end(fakePayload);
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const before = listWhisperModels();
      assert.equal(before.length, 3);
      assert.equal(
        before.every((m) => m.downloaded === false),
        true
      );
      assert.equal(findBestDownloadedWhisperModel("base"), null);

      await assert.rejects(() =>
        downloadWhisperModel("tiny", {
          baseUrl,
          expectedSha256: "0".repeat(64),
        })
      );
      assert.equal(findBestDownloadedWhisperModel("tiny"), null);

      const downloaded = await downloadWhisperModel("tiny", {
        baseUrl,
        expectedSha256: expectedSha,
      });
      assert.equal(downloaded.downloaded, true);
      assert.equal(downloaded.sizeBytes, fakePayload.length);
      assert.equal(fs.existsSync(downloaded.filePath), true);

      const best = findBestDownloadedWhisperModel("base");
      assert.equal(best?.modelId, "tiny");

      const removed = await deleteWhisperModel("tiny");
      assert.equal(removed, true);
      assert.equal(findBestDownloadedWhisperModel("tiny"), null);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("falls back to DevTranscriptProvider when offline and no model is cached, and reports honest status", async () => {
    await updateRuntimeSettings({
      transcriptProvider: "whisper-local",
      whisperModel: "base",
    });

    const status = await getTranscriptRuntimeStatusAsync();
    assert.equal(status.configuredProvider, "whisper-local");
    assert.equal(status.realAsrConfigured, false);
    assert.ok(status.missingEnvVars.includes("WHISPER_MODEL"));

    const provider = new WhisperLocalTranscriptProvider();
    const srtResult = await provider.transcribe({
      audioFilePath: path.join(tempRoot, "unused.mp3"),
      durationSec: 5,
      mimeType: "audio/mpeg",
      sidecarSubtitles: {
        format: "srt",
        content:
          "1\n00:00:00,000 --> 00:00:02,000\nOffline subtitle cue works.\n",
      },
    });
    assert.equal(srtResult.provider, "creator-subtitles");
    assert.equal(srtResult.segments.length, 1);
    assert.equal(srtResult.segments[0].text, "Offline subtitle cue works.");
  });
});
