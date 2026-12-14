import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { GET as healthGet } from "@/app/api/health/route";
import { resetDatabaseInitForTests } from "@/lib/db";
import { getEnv, getEnvWarnings, resetEnvCache } from "@/lib/env";
import { resolveFfmpegPath, runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import { probeAudioFile, probeMediaFile } from "@/lib/ffmpeg/probe";
import { resetPathsCacheForTests } from "@/lib/paths";
import { resetWorkerHostForTests } from "@/lib/queue/worker-host";

describe("env empty-string normalization, resilient fallbacks, and audio-only ffprobe", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-env-probe-test-${Date.now()}`);

  after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("normalizes empty strings, auto-generates weak secrets, and falls back safely without throwing or leaking tokens", async () => {
    const dataDir = path.join(tempRoot, "data-root");
    await fs.mkdir(dataDir, { recursive: true });

    const trackedKeys = [
      "CLIPFORGE_DATA_DIR",
      "DATABASE_URL",
      "TRANSCRIPT_PROVIDER",
      "WHISPER_MODEL",
      "FFMPEG_PATH",
      "AUTH_SECRET",
      "STORAGE_SIGNING_SECRET",
      "MAX_UPLOAD_SIZE_MB",
      "APP_BASE_URL",
    ] as const;

    const prev: Record<string, string | undefined> = {};
    for (const k of trackedKeys) {
      prev[k] = process.env[k];
    }

    try {
      process.env.CLIPFORGE_DATA_DIR = dataDir;
      process.env.DATABASE_URL = "";
      process.env.TRANSCRIPT_PROVIDER = "   ";
      process.env.WHISPER_MODEL = "";
      process.env.FFMPEG_PATH = "";
      process.env.AUTH_SECRET = "replace-with-local-dev-auth-secret-32chars";
      process.env.STORAGE_SIGNING_SECRET = "";
      resetEnvCache();

      const envEmpty = getEnv();
      assert.equal(envEmpty.TRANSCRIPT_PROVIDER, "whisper-local");
      assert.equal(envEmpty.WHISPER_MODEL, "base");
      assert.equal(envEmpty.FFMPEG_PATH, "");
      assert.ok(envEmpty.DATABASE_URL.startsWith("file:"));
      assert.ok(envEmpty.DATABASE_URL.includes("clipforge.db"));
      assert.match(envEmpty.AUTH_SECRET, /^[0-9a-f]{64}$/);
      assert.match(envEmpty.STORAGE_SIGNING_SECRET, /^[0-9a-f]{64}$/);

      const placeholderWarnings = getEnvWarnings();
      assert.ok(
        placeholderWarnings.some((w) => w.includes("AUTH_SECRET")),
        `Expected placeholder AUTH_SECRET warning, got: ${JSON.stringify(placeholderWarnings)}`
      );

      // Invalid values must never throw and must never echo raw secret-like tokens
      const leakedToken = "AQ.InvalidLeakedToken1234567890abcdef";
      process.env.TRANSCRIPT_PROVIDER = leakedToken;
      process.env.DATABASE_URL = "postgresql://user:secretpass@localhost:5432/db";
      process.env.MAX_UPLOAD_SIZE_MB = "not-a-number";
      process.env.APP_BASE_URL = "not a valid url";
      resetEnvCache();

      const envFallback = getEnv();
      assert.equal(envFallback.TRANSCRIPT_PROVIDER, "whisper-local");
      assert.ok(envFallback.DATABASE_URL.startsWith("file:"));
      assert.equal(envFallback.MAX_UPLOAD_SIZE_MB, 500);
      assert.equal(envFallback.APP_BASE_URL, "http://localhost:3000");

      const warnings = getEnvWarnings();
      assert.ok(warnings.length >= 4);
      const joined = warnings.join("\n");
      assert.equal(joined.includes(leakedToken), false);
      assert.equal(joined.includes("secretpass"), false);
    } finally {
      for (const k of trackedKeys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      resetEnvCache();
    }
  });

  it("accepts audio-only files in probeAudioFile while probeMediaFile still requires video", async () => {
    await fs.mkdir(tempRoot, { recursive: true });
    const audioPath = path.join(tempRoot, "sine-track.mp3");
    const ffmpegBin = resolveFfmpegPath();

    const gen = await runSpawnedProcess(ffmpegBin, [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "96k",
      audioPath,
    ]);
    assert.equal(gen.code, 0, `Audio fixture generation failed: ${gen.stderr}`);

    const audioMeta = await probeAudioFile(audioPath);
    assert.equal(audioMeta.hasAudio, true);
    assert.equal(audioMeta.hasVideo, false);
    assert.equal(audioMeta.width, 0);
    assert.equal(audioMeta.height, 0);
    assert.ok(audioMeta.durationSec >= 1.5 && audioMeta.durationSec <= 2.5);

    await assert.rejects(
      () => probeMediaFile(audioPath),
      /does not contain a valid video stream/
    );
  });

  it("GET /api/health returns 503 degraded when embedded worker is disabled, and 200 ok with workerAlive=true when enabled", async () => {
    const healthDataDir = path.join(tempRoot, "health-data");
    await fs.mkdir(healthDataDir, { recursive: true });

    const trackedKeys = [
      "CLIPFORGE_DATA_DIR",
      "DATABASE_URL",
      "CLIPFORGE_DISABLE_WORKER",
      "TRANSCRIPT_PROVIDER",
    ] as const;
    const prev: Record<string, string | undefined> = {};
    for (const k of trackedKeys) {
      prev[k] = process.env[k];
    }

    const leakedToken = "AQ.HealthLeak+Test/Token=1234567890";

    try {
      await resetWorkerHostForTests();
      await resetDatabaseInitForTests();
      process.env.CLIPFORGE_DATA_DIR = healthDataDir;
      delete process.env.DATABASE_URL;
      process.env.CLIPFORGE_DISABLE_WORKER = "1";
      process.env.TRANSCRIPT_PROVIDER = leakedToken;
      resetEnvCache();
      resetPathsCacheForTests();

      const startedAt = Date.now();
      const response = await healthGet();
      const elapsedMs = Date.now() - startedAt;
      const body = (await response.json()) as Record<string, unknown>;

      assert.ok(
        elapsedMs < 5000,
        `Expected /api/health with disabled worker to settle in <5000ms, took ${elapsedMs}ms`
      );
      assert.equal(response.status, 503);
      assert.equal(body.status, "degraded");
      assert.equal(body.db, "connected");
      assert.equal(body.queue, "sqlite");
      assert.equal(body.redis, undefined);
      assert.equal(body.workerAlive, false);
      assert.equal(body.dataDir, path.resolve(healthDataDir));
      assert.equal(body.transcriptProvider, "whisper-local");
      assert.ok(Array.isArray(body.warnings) && body.warnings.length >= 1);
      assert.equal(JSON.stringify(body).includes(leakedToken), false);

      delete process.env.CLIPFORGE_DISABLE_WORKER;
      const okResponse = await healthGet();
      const okBody = (await okResponse.json()) as Record<string, unknown>;
      assert.equal(okResponse.status, 200);
      assert.equal(okBody.status, "ok");
      assert.equal(okBody.db, "connected");
      assert.equal(okBody.queue, "sqlite");
      assert.equal(okBody.workerAlive, true);
    } finally {
      await resetWorkerHostForTests();
      await resetDatabaseInitForTests();
      for (const k of trackedKeys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      resetEnvCache();
      resetPathsCacheForTests();
    }
  });
});
