import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  expect,
  test as base,
  type APIRequestContext,
} from "@playwright/test";
import { buildTokenHeaders, waitForHealth } from "./api-client";
import {
  ffmpegPath,
  ffprobePath,
  generateAudioOnlyMp4,
  generateCorruptFile,
  generateEmptyFile,
  generateSrtFile,
  generateStandardMp4,
  generateStreamerSplitMp4,
  generateVttFile,
  probeMedia,
  sampleFrameRgb,
  sampleScaledFrameRgb24,
  type MediaProbeResult,
  type StandardMp4Options,
  type StreamerSplitMp4Options,
  type SubtitleCueInput,
} from "./media-fixtures";
import { bootIsolatedServer, type ServerHandle } from "./server-harness";

export { bootIsolatedServer, expect };

export interface MediaFixturesHandle {
  dir: string;
  filePath: (filename: string) => string;
  generateStandardMp4: (
    filename?: string,
    opts?: StandardMp4Options
  ) => string;
  generateStreamerSplitMp4: (
    filename?: string,
    opts?: StreamerSplitMp4Options
  ) => string;
  generateAudioOnlyMp4: (
    filename?: string,
    opts?: { durationSec?: number }
  ) => string;
  generateSrtFile: (filename?: string, cues?: SubtitleCueInput[]) => string;
  generateVttFile: (filename?: string, cues?: SubtitleCueInput[]) => string;
  generateCorruptFile: (
    filename?: string,
    content?: string | Buffer
  ) => string;
  generateEmptyFile: (filename?: string) => string;
  probeMedia: (filePath: string) => MediaProbeResult;
  sampleFrameRgb: (
    videoPath: string,
    timeSec: number,
    x: number,
    y: number
  ) => { r: number; g: number; b: number };
  sampleScaledFrameRgb24: (
    videoPath: string,
    timeSec: number,
    width: number,
    height: number
  ) => Buffer;
}

interface WorkerServerContext {
  baseUrl: string;
  dataDir: string;
  handle: ServerHandle | null;
}

export interface ClipForgeTestFixtures {
  baseUrl: string;
  dataDir: string;
  api: APIRequestContext;
  withDesktopToken: (token: string) => Promise<APIRequestContext>;
  mediaFixtures: MediaFixturesHandle;
  ffmpegPath: string;
  ffprobePath: string;
}

export interface ClipForgeWorkerFixtures {
  _workerServer: WorkerServerContext;
}

export const test = base.extend<
  ClipForgeTestFixtures,
  ClipForgeWorkerFixtures
>({
  _workerServer: [
    async ({ playwright }, provide) => {
      const externalUrl = process.env.E2E_BASE_URL?.trim();
      if (externalUrl) {
        const normalizedUrl = externalUrl.replace(/\/+$/, "");
        const externalDataDir = process.env.E2E_DATA_DIR?.trim() ?? "";
        const reqCtx = await playwright.request.newContext({
          baseURL: normalizedUrl,
        });
        try {
          await waitForHealth(reqCtx, {
            timeoutMs: 30_000,
            requireWorkerAlive: false,
            allowDegraded: true,
          });
        } finally {
          await reqCtx.dispose();
        }
        await provide({
          baseUrl: normalizedUrl,
          dataDir: externalDataDir,
          handle: null,
        });
        return;
      }

      const handle = await bootIsolatedServer();
      try {
        await provide({
          baseUrl: handle.baseUrl,
          dataDir: handle.dataDir,
          handle,
        });
      } finally {
        await handle.stop();
      }
    },
    { scope: "worker" },
  ],

  baseURL: async ({ _workerServer }, provide) => {
    await provide(_workerServer.baseUrl);
  },

  baseUrl: async ({ _workerServer }, provide) => {
    await provide(_workerServer.baseUrl);
  },

  dataDir: async ({ _workerServer }, provide) => {
    await provide(_workerServer.dataDir);
  },

  api: async ({ playwright, _workerServer }, provide) => {
    const ctx = await playwright.request.newContext({
      baseURL: _workerServer.baseUrl,
    });
    try {
      await provide(ctx);
    } finally {
      await ctx.dispose();
    }
  },

  withDesktopToken: async ({ playwright, _workerServer }, provide) => {
    const created: APIRequestContext[] = [];
    const factory = async (token: string): Promise<APIRequestContext> => {
      const ctx = await playwright.request.newContext({
        baseURL: _workerServer.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(token),
      });
      created.push(ctx);
      return ctx;
    };

    try {
      await provide(factory);
    } finally {
      await Promise.all(created.map((ctx) => ctx.dispose()));
    }
  },

  mediaFixtures: async ({}, provide) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipforge-e2e-media-"));
    const resolveTarget = (filename: string): string =>
      path.isAbsolute(filename) ? filename : path.join(dir, filename);

    const fixtures: MediaFixturesHandle = {
      dir,
      filePath: resolveTarget,
      generateStandardMp4: (filename = "standard.mp4", opts) =>
        generateStandardMp4(resolveTarget(filename), opts),
      generateStreamerSplitMp4: (filename = "streamer-split.mp4", opts) =>
        generateStreamerSplitMp4(resolveTarget(filename), opts),
      generateAudioOnlyMp4: (filename = "audio-only.mp4", opts) =>
        generateAudioOnlyMp4(resolveTarget(filename), opts),
      generateSrtFile: (filename = "captions.srt", cues) =>
        generateSrtFile(resolveTarget(filename), cues),
      generateVttFile: (filename = "captions.vtt", cues) =>
        generateVttFile(resolveTarget(filename), cues),
      generateCorruptFile: (filename = "corrupt.txt", content) =>
        generateCorruptFile(resolveTarget(filename), content),
      generateEmptyFile: (filename = "empty.mp4") =>
        generateEmptyFile(resolveTarget(filename)),
      probeMedia,
      sampleFrameRgb,
      sampleScaledFrameRgb24,
    };

    try {
      await provide(fixtures);
    } finally {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  },

  ffmpegPath: async ({}, provide) => {
    await provide(ffmpegPath);
  },

  ffprobePath: async ({}, provide) => {
    await provide(ffprobePath);
  },
});
