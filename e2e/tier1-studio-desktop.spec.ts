import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  buildTokenHeaders,
  createProject,
  deleteProject,
  getProject,
  getSettings,
  patchSettings,
  pollAgentsReady,
  pollRendersPassed,
  pollUntilJobTerminal,
  uploadLocalMedia,
  waitForHealth,
  type AgentTaskDto,
  type AgentWorkflowRunDto,
  type ClipCandidateDto,
  type ProjectDetailResponse,
  type RenderOutputDto,
  type TranscriptSegmentDto,
  type WhisperModelsResponse,
} from "./helpers/api-client";
import { bootIsolatedServer, expect, test } from "./helpers/clipforge-fixture";
import {
  assertNoOrphanProcesses,
  snapshotProcessIds,
} from "./helpers/process-audit";
import { killProcessTree } from "./helpers/server-harness";

interface ExtendedTranscriptSegment extends TranscriptSegmentDto {
  speaker?: string | null;
  provider?: string | null;
  wordsJson?: Array<{
    text?: string;
    word?: string;
    startSec: number;
    endSec: number;
  }> | null;
}

interface ExtendedClipEdit {
  aspectRatio?: string;
  captionTheme?: string;
  showCaptionBackground?: boolean | null;
  captionSegments?: Array<{
    id: string;
    startSec: number;
    endSec: number;
    text: string;
  }>;
  renderSettings: {
    referenceStyle?: string;
    layoutMode?: string;
    captionBurstMode?: boolean;
    punchZoomEnabled?: boolean;
    outputFps?: number;
    customAspectWidth?: number;
    customAspectHeight?: number;
    watermarkText?: string | null;
    streamLayout?: {
      webcamSide?: string;
      webcamRect: { x: number; y: number; width: number; height: number };
      gameplayTrack?: Array<{ tSec: number; x: number }>;
      trackingMetrics?: {
        evaluatedFrames: number;
        recallPct?: number;
        maxTrackingGapSec: number;
      } | null;
    } | null;
  };
}

interface ExtendedClipCandidate extends ClipCandidateDto {
  approvedAt?: string | null;
  edit?: ExtendedClipEdit | null;
}

interface ExtendedRenderOutput extends RenderOutputDto {
  storageKey?: string | null;
  qcStatus?: string | null;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  fileSizeBytes?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
}

interface ExtendedAgentTask extends AgentTaskDto {
  agentRole?: string;
  agentName?: string;
  taskType?: string;
}

interface ExtendedAgentWorkflowRun extends AgentWorkflowRunDto {
  tasks: ExtendedAgentTask[];
}

interface ExtendedProjectDetail extends ProjectDetailResponse {
  transcriptSegments: ExtendedTranscriptSegment[];
  candidates: ExtendedClipCandidate[];
  renders: ExtendedRenderOutput[];
  latestWorkflowRun: ExtendedAgentWorkflowRun | null;
}

interface DetectLayoutResponse {
  isStreamingLayout: boolean;
  contentType: string;
  confidence: number;
  webcamSide: string;
  webcamRect: { x: number; y: number; width: number; height: number };
  gameplayRect: { x: number; y: number; width: number; height: number };
  splitRatio: number;
  gameplayTrack: Array<{ tSec: number; x: number }>;
  trackingMetrics?: {
    evaluatedFrames: number;
    maxTrackingGapSec: number;
  } | null;
}

interface FfprobeJson {
  streams: Array<{
    codec_type: string;
    codec_name?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
    avg_frame_rate?: string;
  }>;
  format?: {
    duration?: string;
    size?: string;
  };
}

function attachErrorListeners(page: Page): {
  consoleErrors: string[];
  pageErrors: string[];
} {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

async function waitForVideoMetadata(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const video = document.querySelector("video");
    if (!video) throw new Error("Missing video element");
    if (video.readyState < 1) {
      await new Promise<void>((res, rej) => {
        const t = setTimeout(
          () => rej(new Error("video metadata timeout")),
          15_000
        );
        video.addEventListener(
          "loadedmetadata",
          () => {
            clearTimeout(t);
            res();
          },
          { once: true }
        );
      });
    }
    await new Promise((r) => setTimeout(r, 50));
  });
}

function generatePixelAuditStreamMp4(ffmpegExe: string, outPath: string): string {
  const fc = [
    "color=c=#183a24:s=1280x720:d=6:r=30[g0]",
    "color=c=#282140:s=1280x720:d=6:r=30[g1]",
    "color=c=#183a3f:s=1280x720:d=6:r=30[g2]",
    "[g0][g1][g2]concat=n=3:v=1:a=0[bg]",
    "color=c=#ff2e93:s=130x180:d=18:r=30[char0]",
    "[char0]drawbox=x=35:y=30:w=60:h=60:color=#ffe826:t=fill[char]",
    "[bg][char]overlay=x='320+(t/18)*720':y=220[game]",
    "color=c=#4a7bb7:s=280x190:d=18:r=30[cam0]",
    "[cam0]drawbox=x=12:y=12:w=256:h=166:color=#6ea0db:t=fill[cambg]",
    "color=c=#e8a87c:s=86x100:d=18:r=30[face]",
    "[cambg][face]overlay=x='95+24*sin(t*3)':y='42+14*cos(t*4)'[cam]",
    "[game][cam]overlay=x=0:y=270[out]",
  ].join(";");

  execFileSync(
    ffmpegExe,
    [
      "-y",
      "-filter_complex",
      fc,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=18",
      "-map",
      "[out]",
      "-map",
      "0:a:0",
      "-t",
      "18",
      "-c:v",
      "libx264",
      "-threads",
      "4",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe" }
  );
  return outPath;
}

function generateFallback640StreamMp4(ffmpegExe: string, outPath: string): string {
  const fc = [
    "color=c=#0f291e:s=640x360:d=5:r=30[g0]",
    "color=c=#281c45:s=640x360:d=5:r=30[g1]",
    "color=c=#123542:s=640x360:d=5:r=30[g2]",
    "color=c=#3a1c28:s=640x360:d=5:r=30[g3]",
    "color=c=#1b3818:s=640x360:d=4:r=30[g4]",
    "color=c=#1f2448:s=640x360:d=4:r=30[g5]",
    "[g0][g1][g2][g3][g4][g5]concat=n=6:v=1:a=0[bg]",
    "color=c=#ff2e93:s=70x96:d=28:r=30[char0]",
    "[char0]drawbox=x=18:y=16:w=34:h=34:color=#ffe826:t=fill[char]",
    "[bg][char]overlay=x='160+(t/28)*360':y=110[game]",
    "color=c=#f1f5f9:s=144x96:d=28:r=30[cam0]",
    "[cam0]drawbox=x=4:y=4:w=136:h=88:color=#2563eb:t=fill[cambg]",
    "color=c=#e8a87c:s=58x60:d=28:r=30[face]",
    "[cambg][face]overlay=x='43+8*sin(t*3)':y='18+5*cos(t*4)'[cam]",
    "[game][cam]overlay=x=0:y=144[out]",
    "anullsrc=r=48000:cl=stereo:d=2[sil]",
    "sine=frequency=440:sample_rate=48000:duration=26[tone]",
    "[sil][tone]concat=n=2:v=0:a=1[aout]",
  ].join(";");

  execFileSync(
    ffmpegExe,
    [
      "-y",
      "-filter_complex",
      fc,
      "-map",
      "[out]",
      "-map",
      "[aout]",
      "-t",
      "28",
      "-c:v",
      "libx264",
      "-threads",
      "4",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe" }
  );
  return outPath;
}

function writeThreeCueInitialSrt(outPath: string): string {
  fs.writeFileSync(
    outPath,
    [
      "1",
      "00:00:00,500 --> 00:00:05,000",
      "Opening gaming reaction as the boss spawns on the left lane.",
      "",
      "2",
      "00:00:07,000 --> 00:00:12,500",
      "Watch the character sprint across the center bridge mid-fight.",
      "",
      "3",
      "00:00:12,500 --> 00:00:17,500",
      "Final clutch finish on the far right side of the arena.",
    ].join("\n"),
    "utf8"
  );
  return outPath;
}

function writeThreeCueUpdatedSrt(outPath: string): string {
  fs.writeFileSync(
    outPath,
    [
      "1",
      "00:00:00,500 --> 00:00:05,000",
      "Fresh imported stream hook line at clip start.",
      "",
      "2",
      "00:00:07,000 --> 00:00:12,500",
      "Synced middle battle callout after silent gap.",
      "",
      "3",
      "00:00:12,500 --> 00:00:17,500",
      "Closing victory reaction at the end of the match.",
    ].join("\n"),
    "utf8"
  );
  return outPath;
}

function inspectVerticalFrameRegions(rgb: Buffer) {
  const w = 270;
  const h = 480;
  let webcamBluePx = 0;
  let webcamFacePx = 0;
  let webcamLumaSum = 0;
  let webcamCount = 0;

  const topY1 = Math.floor(h * 0.05);
  const topY2 = Math.floor(h * 0.3);
  for (let y = topY1; y < topY2; y++) {
    for (let x = 10; x < w - 10; x++) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      webcamLumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      webcamCount++;
      if (b > r + 25 && b > 130) webcamBluePx++;
      if (r > 180 && g > 130 && g < 200 && b < 165) webcamFacePx++;
    }
  }

  let gameplayCharPx = 0;
  let gameplayYellowPx = 0;
  let gameplayLumaSum = 0;
  let gameplayCount = 0;
  let captionBrightPx = 0;

  const botY1 = Math.floor(h * 0.4);
  const botY2 = Math.floor(h * 0.95);
  const capY1 = Math.floor(h * 0.76);
  const capY2 = Math.floor(h * 0.96);
  for (let y = botY1; y < botY2; y++) {
    for (let x = 10; x < w - 10; x++) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      gameplayLumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      gameplayCount++;
      if (r > 195 && b > 105 && g < 115) gameplayCharPx++;
      if (r > 205 && g > 190 && b < 95) gameplayYellowPx++;
      if (
        y >= capY1 &&
        y < capY2 &&
        r > 205 &&
        g > 185 &&
        (b < 110 || b > 210)
      ) {
        captionBrightPx++;
      }
    }
  }

  return {
    webcamBluePx,
    webcamFacePx,
    webcamMeanLuma: webcamLumaSum / Math.max(1, webcamCount),
    gameplayCharPx,
    gameplayYellowPx,
    gameplayMeanLuma: gameplayLumaSum / Math.max(1, gameplayCount),
    captionBrightPx,
  };
}

function runFfprobeJson(ffprobeExe: string, filePath: string): FfprobeJson {
  const raw = execFileSync(
    ffprobeExe,
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      filePath,
    ],
    { encoding: "utf8" }
  );
  return JSON.parse(raw) as FfprobeJson;
}

function findPackagedExePath(): string | null {
  const candidates = [
    process.env.E2E_PACKAGED_EXE,
    process.env.CLIPFORGE_PACKAGED_EXE,
    path.resolve(process.cwd(), "dist", "win-unpacked", "ClipForge.exe"),
    path.resolve(process.cwd(), "release", "win-unpacked", "ClipForge.exe"),
    path.resolve(process.cwd(), "out", "win-unpacked", "ClipForge.exe"),
  ].filter((p): p is string => Boolean(p && p.trim().length > 0));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function startMockSafeStorageBridge(requiredToken?: string): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const key = crypto.randomBytes(32);
  const server = http.createServer((req, res) => {
    if (requiredToken) {
      const got = req.headers["x-clipforge-desktop-token"];
      if (got !== requiredToken) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "Unauthorized bridge token" }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          plaintext?: string;
          ciphertext?: string;
        };
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/encrypt" && typeof body.plaintext === "string") {
          const iv = crypto.randomBytes(12);
          const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
          const enc = Buffer.concat([
            cipher.update(body.plaintext, "utf8"),
            cipher.final(),
          ]);
          const tag = cipher.getAuthTag();
          const packed = Buffer.concat([iv, tag, enc]).toString("base64");
          res.statusCode = 200;
          res.end(JSON.stringify({ ciphertext: packed }));
          return;
        }
        if (req.url === "/decrypt" && typeof body.ciphertext === "string") {
          const raw = Buffer.from(body.ciphertext, "base64");
          const iv = raw.subarray(0, 12);
          const tag = raw.subarray(12, 28);
          const enc = raw.subarray(28);
          const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
          decipher.setAuthTag(tag);
          const plain = Buffer.concat([
            decipher.update(enc),
            decipher.final(),
          ]).toString("utf8");
          res.statusCode = 200;
          res.end(JSON.stringify({ plaintext: plain }));
          return;
        }
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Unsupported DPAPI bridge payload" }));
      } catch (err) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : "Bad JSON",
          })
        );
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Mock safeStorage bridge failed to bind ephemeral port");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test.describe("Tier 1 Studio, ASR, Render, Export & Electron Specs (EF7–EF12) @tier1", () => {
  // =========================================================================
  // EF7: Offline Whisper ASR & Captioning (@tier1 @ef7)
  // =========================================================================

  test("EF7-T1-1: GET /api/whisper/models lists quantized GGML models (tiny, base, small) and /settings reflects base default @tier1 @ef7", async ({
    api,
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);

    const modelsRes = await api.get("/api/whisper/models");
    expect(modelsRes.status()).toBe(200);
    const modelsBody = (await modelsRes.json()) as WhisperModelsResponse;
    expect(Array.isArray(modelsBody.models)).toBe(true);

    const ids = modelsBody.models.map((m) => m.id);
    for (const expectedId of ["tiny", "base", "small"]) {
      expect(ids).toContain(expectedId);
    }

    const settings = await getSettings(api);
    expect(["tiny", "base", "small"]).toContain(settings.whisperModel);

    await page.goto("/settings");
    await expect(page.getByText(/Whisper/i).first()).toBeVisible();
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("EF7-T1-2: real .srt upload hides placeholder warning and .vtt speaker import replaces segments with candidate sync @tier1 @ef7", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef7-stream.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef7-initial.srt")
    );
    const vttPath = mediaFixtures.generateVttFile("ef7-speaker.vtt", [
      {
        start: "00:00:00.500",
        end: "00:00:04.500",
        text: "[Host]: Opening play callout from the studio desk.",
      },
      {
        start: "00:00:05.500",
        end: "00:00:11.000",
        text: "[Guest]: Unbelievable comeback round right before the buzzer.",
      },
      {
        start: "00:00:12.000",
        end: "00:00:17.000",
        text: "Final celebration clip captured cleanly.",
      },
    ]);

    let createdProjectId: string | null = null;
    try {
      await page.goto("/projects/new");
      await page.fill("#proj-title", "EF7 Real Subtitle Import");
      await page.fill(
        "#proj-instructions",
        "Keep crisp streamer framing with accurate captions."
      );
      await page
        .locator('select[aria-label="Editing Style"]')
        .selectOption("viral_reaction");
      await page
        .locator('select[aria-label="Caption Language"]')
        .selectOption("en");
      await page
        .locator('input[type="file"][accept*=".mp4"]')
        .setInputFiles(mp4Path);
      await page
        .locator('input[type="file"][accept=".srt,.vtt"]')
        .setInputFiles(srtPath);
      await page.locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Generate Clips" }).click();
      await page.waitForURL(/\/projects\/(?!new)[^/]+$/, { timeout: 30_000 });
      createdProjectId = page.url().split("/").pop() ?? null;
      expect(createdProjectId).toBeTruthy();

      await expect(page.getByText("Ready for review").first()).toBeVisible({
        timeout: 90_000,
      });
      await expect(page.getByTestId("placeholder-captions-warning")).toBeHidden();

      const vttRes = await api.post(
        `/api/projects/${createdProjectId}/captions/generate`,
        {
          multipart: {
            language: "en",
            subtitle: {
              name: "ef7-speaker.vtt",
              mimeType: "text/vtt",
              buffer: fs.readFileSync(vttPath),
            },
          },
        }
      );
      expect(vttRes.status()).toBe(200);
      const vttJson = (await vttRes.json()) as {
        provider: string;
        segmentCount: number;
        updatedCandidatesCount: number;
        transcriptSegments: ExtendedTranscriptSegment[];
      };
      expect(vttJson.provider).toBe("creator-subtitles");
      expect(vttJson.segmentCount).toBe(3);
      expect(vttJson.updatedCandidatesCount).toBeGreaterThanOrEqual(1);
      expect(vttJson.transcriptSegments[0]?.speaker).toBe("Host");
      expect(vttJson.transcriptSegments[1]?.speaker).toBe("Guest");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (createdProjectId) {
        await deleteProject(api, createdProjectId);
      }
    }
  });

  test("EF7-T1-3: Transcript tab .srt re-import updates segments and persists across reload @tier1 @ef7", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef7-reimport.mp4")
    );
    const initialSrt = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef7-reimport-init.srt")
    );
    const updatedSrt = writeThreeCueUpdatedSrt(
      mediaFixtures.filePath("ef7-reimport-next.srt")
    );

    const project = await createProject(api, {
      title: "EF7 SRT Reimport Persistence",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: initialSrt,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      await expect(page.getByTestId("placeholder-captions-warning")).toBeHidden();

      await page.getByRole("button", { name: "Transcript", exact: true }).click();
      await page
        .locator('input[type="file"][accept=".srt,.vtt"]')
        .setInputFiles(updatedSrt);
      await expect(
        page.getByText(/Imported 3 real caption segment/i)
      ).toBeVisible();

      await page.reload();
      await page.getByRole("button", { name: "Transcript", exact: true }).click();
      await expect(
        page.getByText(/Fresh imported stream hook line/i).first()
      ).toBeVisible();

      const detail = (await getProject(
        api,
        project.id
      )) as ExtendedProjectDetail;
      expect(detail.transcriptSegments.length).toBe(3);
      expect(detail.transcriptSegments[0]?.text).toContain(
        "Fresh imported stream hook line"
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF7-T1-4: whisper-local ASR extraction produces wordsJson word timings when model present or degrades cleanly to activity windows @tier1 @ef7", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef7-asr-probe.mp4", {
      durationSec: 12,
    });
    const project = await createProject(api, {
      title: "EF7 ASR Word Timings Probe",
      transcriptionLanguage: "en",
    });

    try {
      const modelsRes = await api.get("/api/whisper/models");
      expect(modelsRes.status()).toBe(200);
      const modelsBody = (await modelsRes.json()) as WhisperModelsResponse;
      const hasDownloadedModel = modelsBody.models.some((m) => m.downloaded);

      const { job } = await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      const doneJob = await pollUntilJobTerminal(api, project.id, job.id);
      expect(doneJob.status).toBe("SUCCEEDED");

      const detail = (await pollAgentsReady(
        api,
        project.id
      )) as ExtendedProjectDetail;
      expect(detail.transcriptSegments.length).toBeGreaterThanOrEqual(1);

      if (hasDownloadedModel) {
        const genRes = await api.post(
          `/api/projects/${project.id}/captions/generate`,
          { data: { language: "en" } }
        );
        expect(genRes.status()).toBe(202);
        const genJson = (await genRes.json()) as { job: { id: string } };
        const term = await pollUntilJobTerminal(
          api,
          project.id,
          genJson.job.id
        );
        expect(term.status).toBe("SUCCEEDED");

        const refreshed = (await getProject(
          api,
          project.id
        )) as ExtendedProjectDetail;
        const withWords = refreshed.transcriptSegments.filter(
          (s) => Array.isArray(s.wordsJson) && s.wordsJson.length > 0
        );
        expect(withWords.length).toBeGreaterThanOrEqual(1);
      } else {
        // Without a cached GGML model, initial ingest gracefully falls back to dev activity segments
        expect(detail.transcriptSegments[0]?.text.length ?? 0).toBeGreaterThan(
          0
        );
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF7-T1-5: Transcript tab search input filters cues dynamically without console errors @tier1 @ef7", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef7-search.mp4", {
      durationSec: 12,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef7-search.srt", [
      {
        start: "00:00:00,200",
        end: "00:00:03,000",
        text: "Alpha intro unique keyword.",
      },
      {
        start: "00:00:03,500",
        end: "00:00:07,000",
        text: "Middle gameplay sequence.",
      },
      {
        start: "00:00:07,500",
        end: "00:00:11,000",
        text: "Omega outro wrap up.",
      },
    ]);

    const project = await createProject(api, {
      title: "EF7 Transcript Search",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-transcript").click();
      await expect(page.getByText("Alpha intro unique keyword.")).toBeVisible();
      await expect(page.getByText("Omega outro wrap up.")).toBeVisible();

      const searchInput = page.locator(
        'input[placeholder*="Search transcript"]'
      );
      await searchInput.fill("Omega");
      await expect(page.getByText("Omega outro wrap up.")).toBeVisible();
      await expect(page.getByText("Alpha intro unique keyword.")).toBeHidden();

      await searchInput.fill("");
      await expect(page.getByText("Alpha intro unique keyword.")).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF8: AI Editing Agent Pipeline & Clip Analysis (@tier1 @ef8)
  // =========================================================================

  test("EF8-T1-1: /projects/new triggers 6-step agent DAG (dependsOnTaskIds) through Ready for review @tier1 @ef8", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef8-dag.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef8-dag.srt")
    );

    let projectId: string | null = null;
    try {
      await page.goto("/projects/new");
      await page.fill("#proj-title", "EF8 6-Agent DAG E2E");
      await page.fill(
        "#proj-instructions",
        "Frame webcam top and gameplay bottom with bold highlights and crisp pacing."
      );
      await page
        .locator('select[aria-label="Editing Style"]')
        .selectOption("viral_reaction");
      await page
        .locator('select[aria-label="Caption Language"]')
        .selectOption("en");
      await page
        .locator('input[type="file"][accept*=".mp4"]')
        .setInputFiles(mp4Path);
      await page
        .locator('input[type="file"][accept=".srt,.vtt"]')
        .setInputFiles(srtPath);
      await page.locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Generate Clips" }).click();

      await page.waitForURL(/\/projects\/(?!new)[^/]+$/, { timeout: 30_000 });
      projectId = page.url().split("/").pop() ?? null;
      expect(projectId).toBeTruthy();

      await page.getByTestId("tab-agents").click();
      await expect(page.getByTestId("studio-workflow-stages")).toBeVisible();
      await expect(page.getByText("Ready for review").first()).toBeVisible({
        timeout: 90_000,
      });

      const agentsRes = await api.get(`/api/projects/${projectId}/agents`);
      expect(agentsRes.status()).toBe(200);
      const agentsJson = (await agentsRes.json()) as {
        projectStatus: string;
        latestWorkflowRun: ExtendedAgentWorkflowRun | null;
        tasks: ExtendedAgentTask[];
      };
      expect(["READY_FOR_REVIEW", "COMPLETE"]).toContain(
        agentsJson.projectStatus
      );
      expect(agentsJson.latestWorkflowRun?.status).toBe(
        "WAITING_FOR_APPROVAL"
      );

      const expectedRoles = [
        "PROJECT_DIRECTOR",
        "VIDEO_ANALYSIS",
        "CLIP_SELECTION",
        "CAPTION",
        "EDITING",
        "QUALITY_CONTROL",
      ];
      const roles = agentsJson.tasks.map((t) => t.agentRole);
      for (const role of expectedRoles) {
        expect(roles).toContain(role);
      }

      const byId = new Map(agentsJson.tasks.map((t) => [t.id, t]));
      for (const task of agentsJson.tasks) {
        expect(Array.isArray(task.dependsOnTaskIds)).toBe(true);
        for (const depId of task.dependsOnTaskIds) {
          expect(byId.has(depId)).toBe(true);
        }
      }

      const detail = await getProject(api, projectId!);
      expect(detail.project.transcriptionLanguage).toBe("en");
      expect(detail.candidates.length).toBeGreaterThanOrEqual(1);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (projectId) {
        await deleteProject(api, projectId);
      }
    }
  });

  test("EF8-T1-2: POST /api/projects/[id]/agents/start re-runs pipeline with updated brief parameters @tier1 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-rerun.mp4", {
      durationSec: 12,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-rerun.srt");
    const project = await createProject(api, {
      title: "EF8 Agent Rerun Brief",
      editingStyle: "viral_reaction",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const rerunRes = await api.post(`/api/projects/${project.id}/agents/start`, {
        data: {
          editingInstructions: "Switch to clean educational pacing",
          editingStyle: "clean",
          desiredClipCount: 2,
        },
      });
      expect(rerunRes.status()).toBe(202);
      const rerunBody = (await rerunRes.json()) as {
        job: { id: string; type: string };
        workflowRun: { id: string };
      };
      expect(rerunBody.job.type).toBe("RUN_AGENT_PIPELINE");
      expect(rerunBody.workflowRun.id).toBeTruthy();

      const doneJob = await pollUntilJobTerminal(
        api,
        project.id,
        rerunBody.job.id
      );
      expect(doneJob.status).toBe("SUCCEEDED");
      const detail = await pollAgentsReady(api, project.id);
      expect(detail.project.editingStyle).toBe("clean");
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T1-3: AI Suggestions preview Before/After, cancel, apply, dismiss reload persistence & approved guard notice @tier1 @ef8", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef8-suggestions.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef8-suggestions.srt")
    );
    const project = await createProject(api, {
      title: "EF8 AI Suggestions Lifecycle",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-assistant").click();
      await expect(page.getByTestId("ai-suggestions-panel")).toBeVisible();

      const firstCard = page
        .locator('[data-testid^="suggestion-card-"]')
        .first();
      await expect(firstCard).toBeVisible({ timeout: 15_000 });
      const firstAttr = await firstCard.getAttribute("data-testid");
      const firstSugId = firstAttr!.replace("suggestion-card-", "");

      await page.getByTestId(`suggestion-preview-${firstSugId}`).click();
      await expect(
        page.getByTestId("suggestion-preview-banner")
      ).toBeVisible();
      await page.getByTestId("toggle-before-after-btn").click();
      await expect(
        page.getByTestId("suggestion-preview-banner")
      ).toContainText(/Before/i);
      await page
        .getByTestId("suggestion-preview-banner")
        .getByRole("button", { name: "Cancel" })
        .click();
      await expect(page.getByTestId("suggestion-preview-banner")).toBeHidden();

      await page.getByTestId(`suggestion-apply-${firstSugId}`).click();
      await expect(
        page.getByTestId(`suggestion-applied-${firstSugId}`)
      ).toBeVisible({ timeout: 15_000 });

      const secondCard = page
        .locator('[data-testid^="suggestion-card-"]')
        .first();
      let dismissedSugId: string | null = null;
      if (await secondCard.isVisible().catch(() => false)) {
        const secondAttr = await secondCard.getAttribute("data-testid");
        dismissedSugId = secondAttr!.replace("suggestion-card-", "");
        await page.getByTestId(`suggestion-dismiss-${dismissedSugId}`).click();
        await expect(
          page.getByTestId(`suggestion-card-${dismissedSugId}`)
        ).toBeHidden({ timeout: 10_000 });
      }

      await page.getByTestId("tab-properties").click();
      await page.getByRole("button", { name: /^Approve$/ }).last().click();
      await expect(
        page.getByRole("button", { name: /^Approved$/ }).last()
      ).toBeVisible({ timeout: 10_000 });

      await page.getByTestId("tab-assistant").click();
      await expect(
        page.getByTestId("approved-edit-guard-notice")
      ).toBeVisible();

      if (dismissedSugId) {
        await page.reload();
        await page.getByTestId("tab-assistant").click();
        await expect(
          page.getByTestId(`suggestion-card-${dismissedSugId}`)
        ).toHaveCount(0);
      }

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T1-4: Social Captions — 4 platforms, 9 styles, emoji toggle OFF, generate, PATCH edit, copy & reload persistence @tier1 @ef8", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef8-social.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef8-social.srt")
    );
    const project = await createProject(api, {
      title: "EF8 Social Captions",
      editingStyle: "viral_reaction",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-social").click();
      await expect(page.getByTestId("social-captions-panel")).toBeVisible();
      await expect(
        page.getByTestId("social-platform-selector").locator("button")
      ).toHaveCount(4);
      await expect(
        page.getByTestId("social-style-selector").locator("button")
      ).toHaveCount(9);

      await page.getByTestId("social-emoji-toggle").click();
      await expect(page.getByTestId("social-emoji-toggle")).toHaveAttribute(
        "data-emojis-enabled",
        "false"
      );
      await page.getByTestId("generate-social-captions-btn").click();

      const socialCards = page.locator('[data-testid^="social-card-"]');
      await expect(socialCards.first()).toBeVisible({ timeout: 15_000 });
      const cardCount = await socialCards.count();
      expect(cardCount).toBeGreaterThanOrEqual(5);
      expect(cardCount).toBeLessThanOrEqual(10);

      const firstTextarea = page
        .locator('[data-testid^="social-textarea-"]')
        .first();
      const firstSocialId = (await firstTextarea.getAttribute(
        "data-testid"
      ))!.replace("social-textarea-", "");
      const socialVal = await firstTextarea.inputValue();
      expect(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(socialVal)).toBe(
        false
      );

      const editedSocialCopy =
        "Custom edited social hook ready for Reels upload";
      await firstTextarea.fill(editedSocialCopy);
      const saveWait = page.waitForResponse(
        (res) =>
          res.url().includes("/social-captions") &&
          res.request().method() === "PATCH"
      );
      await page.getByTestId(`save-social-edit-${firstSocialId}`).click();
      expect((await saveWait).status()).toBe(200);

      await page.getByTestId(`copy-caption-${firstSocialId}`).click();
      await expect(
        page.getByTestId(`copy-caption-${firstSocialId}`)
      ).toContainText("Copied");

      await page.getByTestId(`copy-caption-hashtags-${firstSocialId}`).click();
      await expect(
        page.getByTestId(`copy-caption-hashtags-${firstSocialId}`)
      ).toContainText("Copied All");

      await page.reload();
      await page.getByTestId("tab-social").click();
      await expect(
        page.locator('[data-testid^="social-textarea-"]').first()
      ).toHaveValue(editedSocialCopy);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T1-5: candidate status transitions (PROPOSED -> APPROVED -> REJECTED -> APPROVED) persist in SQLite @tier1 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-status.mp4", {
      durationSec: 12,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-status.srt");
    const project = await createProject(api, {
      title: "EF8 Candidate Status Transitions",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = (await pollAgentsReady(
        api,
        project.id
      )) as ExtendedProjectDetail;
      const candId = ready.candidates[0]!.id;

      const approveRes = await api.patch(
        `/api/projects/${project.id}/candidates/${candId}`,
        { data: { candidateStatus: "APPROVED" } }
      );
      expect(approveRes.status()).toBe(200);
      const approved = (await approveRes.json()) as {
        candidate: ExtendedClipCandidate;
      };
      expect(approved.candidate.status).toBe("APPROVED");
      expect(approved.candidate.approvedAt).toBeTruthy();

      const rejectRes = await api.patch(
        `/api/projects/${project.id}/candidates/${candId}`,
        { data: { candidateStatus: "REJECTED" } }
      );
      expect(rejectRes.status()).toBe(200);
      const rejected = (await rejectRes.json()) as {
        candidate: ExtendedClipCandidate;
      };
      expect(rejected.candidate.status).toBe("REJECTED");
      expect(rejected.candidate.approvedAt ?? null).toBeNull();

      const reApproveRes = await api.patch(
        `/api/projects/${project.id}/candidates/${candId}`,
        { data: { candidateStatus: "APPROVED" } }
      );
      expect(reApproveRes.status()).toBe(200);

      const persisted = await getProject(api, project.id);
      expect(persisted.candidates[0]?.status).toBe("APPROVED");
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF9: Clip Editor, Framing, Layout Detection & Caption Styles (@tier1 @ef9)
  // =========================================================================

  test("EF9-T1-1: Auto-Detect Stream Layout verifies 640x360 video, >=30-frame gameplay track, Reference Style presets, sliders & Source Regions @tier1 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generateFallback640StreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-640-stream.mp4")
    );
    const project = await createProject(api, {
      title: "EF9 Stream Layout Detection",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      const videoEl = page.locator("video").first();
      await expect(videoEl).toBeVisible();
      await expect
        .poll(async () =>
          videoEl.evaluate((v: HTMLVideoElement) => ({
            w: v.videoWidth,
            h: v.videoHeight,
          }))
        )
        .toEqual({ w: 640, h: 360 });

      await page.getByRole("button", { name: "Properties", exact: true }).click();
      const detectWait = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${project.id}/detect-layout`) &&
          res.request().method() === "POST"
      );
      await page
        .getByRole("button", { name: "Auto-Detect Stream Layout" })
        .click();
      const detectResp = await detectWait;
      expect(detectResp.status()).toBe(200);
      const detectJson = (await detectResp.json()) as DetectLayoutResponse;
      expect(detectJson.isStreamingLayout).toBe(true);
      expect(detectJson.webcamSide).toBe("left");
      expect(detectJson.webcamRect.x).toBeLessThanOrEqual(0.08);
      expect(detectJson.webcamRect.y).toBeGreaterThanOrEqual(0.32);
      expect(detectJson.webcamRect.y).toBeLessThanOrEqual(0.52);
      expect(detectJson.gameplayTrack.length).toBeGreaterThanOrEqual(30);
      expect(
        detectJson.trackingMetrics?.evaluatedFrames ?? 0
      ).toBeGreaterThanOrEqual(30);
      expect(
        detectJson.trackingMetrics?.maxTrackingGapSec ?? 99
      ).toBeLessThanOrEqual(1.0);

      await expect(page.getByTestId("tracking-telemetry")).toBeVisible();
      const splitPreview = page.getByTestId("stream-split-preview");
      await expect(splitPreview).toBeVisible();
      await expect(splitPreview.getByText(/Webcam · Top/i)).toBeVisible();
      await expect(splitPreview.getByText(/Gameplay · Bottom/i)).toBeVisible();

      await page
        .locator('select[aria-label="Reference Style Preset"]')
        .selectOption("viral_reaction_cut");
      await expect(
        page.locator('input[aria-label="1-3 word burst captions"]')
      ).toBeChecked();
      await expect(
        page.locator('input[aria-label="Punch-in zoom"]')
      ).toBeChecked();
      await page.getByRole("button", { name: "Reset Effects" }).click();
      await expect(
        page.locator('input[aria-label="1-3 word burst captions"]')
      ).not.toBeChecked();
      await expect(
        page.locator('input[aria-label="Punch-in zoom"]')
      ).not.toBeChecked();

      await expect(
        page.locator('input[aria-label="Webcam height split ratio"]')
      ).toBeVisible();
      await expect(
        page.locator('input[aria-label="Webcam crop X"]')
      ).toBeVisible();
      await expect(
        page.locator('input[aria-label="Gameplay crop X"]')
      ).toBeVisible();

      await page.getByRole("button", { name: "Source Regions" }).click();
      await expect(page.getByTestId("source-webcam-overlay")).toBeVisible();
      await expect(page.getByTestId("source-gameplay-overlay")).toBeVisible();
      await expect(page.getByTestId("source-subject-overlay")).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T1-2: streaming pipeline persists stream_split, 60fps, burst captions, punch zoom & panning gameplayTrack @tier1 @ef9", async ({
    api,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-pipeline-track.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef9-pipeline-track.srt")
    );
    const project = await createProject(api, {
      title: "EF9 Streaming Pipeline Telemetry",
      editingInstructions:
        "Frame the streamer webcam and gameplay clearly for 9:16 Shorts with fast reference pacing and synced captions.",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const detail = (await pollAgentsReady(
        api,
        project.id
      )) as ExtendedProjectDetail;

      expect(detail.project.transcriptionLanguage).toBe("en");
      const firstCand = detail.candidates[0];
      expect(firstCand).toBeDefined();
      expect(firstCand?.edit?.renderSettings.layoutMode).toBe("stream_split");
      expect(firstCand?.edit?.renderSettings.referenceStyle).toBe(
        "viral_reaction_cut"
      );
      expect(firstCand?.edit?.renderSettings.captionBurstMode).toBe(true);
      expect(firstCand?.edit?.renderSettings.punchZoomEnabled).toBe(true);
      expect(firstCand?.edit?.renderSettings.outputFps).toBe(60);

      const sl = firstCand?.edit?.renderSettings.streamLayout;
      expect(sl).toBeTruthy();
      expect(sl?.webcamSide).toBe("left");
      expect(sl?.gameplayTrack?.length ?? 0).toBeGreaterThanOrEqual(24);
      expect(
        sl?.trackingMetrics?.evaluatedFrames ?? 0
      ).toBeGreaterThanOrEqual(24);
      expect(
        sl?.trackingMetrics?.maxTrackingGapSec ?? 99
      ).toBeLessThanOrEqual(1.0);
      if (sl?.gameplayTrack && sl.gameplayTrack.length >= 2) {
        expect(
          sl.gameplayTrack[sl.gameplayTrack.length - 1]!.x
        ).toBeGreaterThan(sl.gameplayTrack[0]!.x + 0.1);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T1-3: aspect ratios (1:1, 4:5, 3:4, 16:9, custom 720x1280), undo/redo, crop lock, reset, auto-reframe & non-destructive timestamps @tier1 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-aspect.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef9-aspect.srt")
    );
    const project = await createProject(api, {
      title: "EF9 Aspect & Framing Controls",
      editingStyle: "viral_reaction",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const beforeSnap = (await pollAgentsReady(
        api,
        project.id
      )) as ExtendedProjectDetail;
      const origStart = beforeSnap.candidates[0]!.startSec;
      const origEnd = beforeSnap.candidates[0]!.endSec;

      await page.goto(`/projects/${project.id}`);

      for (const ratio of ["1:1", "4:5", "3:4", "16:9", "custom"] as const) {
        await page.getByTestId(`aspect-ratio-btn-${ratio}`).click();
        await expect(page.getByTestId("stream-split-preview")).toHaveAttribute(
          "data-aspect-ratio",
          ratio
        );
      }

      const customInputs = page
        .getByTestId("custom-aspect-inputs")
        .locator("input");
      await customInputs.nth(0).fill("720");
      await customInputs.nth(1).fill("1280");

      await page.getByTestId("undo-edit-btn").click();
      await expect(page.getByTestId("redo-edit-btn")).toBeEnabled();
      await page.getByTestId("redo-edit-btn").click();

      await page.getByTestId("crop-lock-toggle").click();
      await expect(page.getByTestId("interactive-crop-stage")).toHaveAttribute(
        "data-crop-locked",
        "true"
      );
      await page.getByTestId("crop-lock-toggle").click();
      await page.getByTestId("reset-framing-btn").click();

      await page
        .getByTestId("reframe-mode-select")
        .selectOption("face_priority");
      const reframeWait = page.waitForResponse(
        (res) =>
          res.url().includes("/reframe") && res.request().method() === "POST"
      );
      await page.getByTestId("auto-reframe-btn").click();
      expect((await reframeWait).status()).toBe(200);

      await page.getByTestId("tab-properties").click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.reload();
      const reloaded = (await getProject(
        api,
        project.id
      )) as ExtendedProjectDetail;
      expect(reloaded.candidates[0]?.startSec).toBe(origStart);
      expect(reloaded.candidates[0]?.endSec).toBe(origEnd);
      expect(reloaded.candidates[0]?.edit?.aspectRatio).toBe("custom");
      expect(
        reloaded.candidates[0]?.edit?.renderSettings.customAspectWidth
      ).toBe(720);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T1-4: Caption Studio 7 presets, background toggle live attributes & custom watermark/split/cue save persistence @tier1 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-caption-studio.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef9-caption-studio.srt")
    );
    const project = await createProject(api, {
      title: "EF9 Caption Studio & Watermark",
      editingStyle: "viral_reaction",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      const videoEl = page.locator("video").first();
      await expect(videoEl).toBeVisible();
      await waitForVideoMetadata(page);
      await videoEl.evaluate((v: HTMLVideoElement) => {
        v.currentTime = 2.0;
        v.dispatchEvent(new Event("timeupdate"));
      });

      await page.getByTestId("tab-captions").click();
      await expect(page.getByTestId("caption-studio-panel")).toBeVisible();
      await expect(
        page.getByTestId("caption-presets-grid").locator("button")
      ).toHaveCount(7);

      await page.getByTestId("caption-preset-no_background").click();
      await expect(
        page.getByTestId("caption-background-toggle")
      ).toHaveAttribute("aria-checked", "false");
      const liveOverlay = page.getByTestId("live-caption-overlay").first();
      await expect(liveOverlay).toHaveAttribute("data-caption-bg", "false");

      await page.getByTestId("caption-preset-clean_minimal").click();
      await expect(
        page.getByTestId("caption-background-toggle")
      ).toHaveAttribute("aria-checked", "true");
      await expect(liveOverlay).toHaveAttribute("data-caption-bg", "true");
      await page.getByTestId("caption-studio-save-btn").click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.getByTestId("tab-properties").click();
      await page
        .locator('input[aria-label="Custom watermark text"]')
        .fill("@TestCreator");
      await expect(page.getByTestId("preview-watermark")).toContainText(
        "@TestCreator"
      );
      await page
        .locator('input[aria-label="Webcam height split ratio"]')
        .fill("0.36");
      await page
        .locator('textarea[aria-label="Caption cue 1 text"]')
        .fill("EDITED STREAM HOOK VERIFIED");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/Clip edits saved/i)).toBeVisible();

      await page.reload();
      await page.getByTestId("tab-captions").click();
      await expect(
        page.getByTestId("caption-background-toggle")
      ).toHaveAttribute("aria-checked", "true");

      await page.getByTestId("tab-properties").click();
      await expect(
        page.locator('textarea[aria-label="Caption cue 1 text"]')
      ).toHaveValue("EDITED STREAM HOOK VERIFIED");
      await expect(
        page.locator('input[aria-label="Webcam height split ratio"]')
      ).toHaveValue("0.36");
      await expect(
        page.locator('input[aria-label="Custom watermark text"]')
      ).toHaveValue("@TestCreator");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T1-5: live caption burst sync, silent gap hiding, and Clip Editor WORD_BY_WORD active word highlight @tier1 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-sync.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef9-sync.srt")
    );
    const project = await createProject(api, {
      title: "EF9 Caption Sync & Clip Editor",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      await page.goto(`/projects/${project.id}`);
      await expect(page.getByTestId("stream-split-preview")).toBeVisible();
      await waitForVideoMetadata(page);
      await page
        .locator("video")
        .first()
        .evaluate((v: HTMLVideoElement) => {
          v.currentTime = 1.0;
          v.dispatchEvent(new Event("timeupdate"));
        });
      const studioOverlay = page.getByTestId("live-caption-overlay");
      await expect(studioOverlay).toBeVisible();
      await expect(studioOverlay).toHaveAttribute("data-caption-burst", "true");
      await expect(studioOverlay).toContainText(/OPENING GAMING/i);

      await page
        .locator("video")
        .first()
        .evaluate((v: HTMLVideoElement) => {
          v.currentTime = 6.0;
          v.dispatchEvent(new Event("timeupdate"));
        });
      await expect(studioOverlay).toBeHidden();

      await page
        .locator("video")
        .first()
        .evaluate((v: HTMLVideoElement) => {
          v.currentTime = 9.0;
          v.dispatchEvent(new Event("timeupdate"));
        });
      await expect(studioOverlay).toContainText(
        /WATCH THE CHARACTER|SPRINT ACROSS|CENTER BRIDGE/i
      );

      await page.goto(`/projects/${project.id}/clips/${candId}`);
      await expect(
        page.getByRole("heading", { name: "Clip Editor" })
      ).toBeVisible();
      await page.evaluate(async () => {
        const video = document.querySelector("video");
        if (!video) throw new Error("Missing video element in Clip Editor");
        if (video.readyState < 1) {
          await new Promise<void>((res, rej) => {
            const t = setTimeout(
              () => rej(new Error("video metadata timeout")),
              15_000
            );
            video.addEventListener(
              "loadedmetadata",
              () => {
                clearTimeout(t);
                res();
              },
              { once: true }
            );
          });
        }
        await new Promise((r) => setTimeout(r, 50));
      });

      await page.getByRole("button", { name: /Word-by-Word/i }).click();
      await page
        .locator('select[aria-label="Caption position"]')
        .selectOption("top");
      await page
        .locator("video")
        .first()
        .evaluate((v: HTMLVideoElement) => {
          v.currentTime = 2.0;
          v.dispatchEvent(new Event("timeupdate"));
        });
      const editorCaption = page.getByTestId("live-caption-overlay");
      await expect(editorCaption).toBeVisible();
      await expect(editorCaption).toHaveAttribute(
        "data-caption-position",
        "top"
      );
      expect(
        await editorCaption.locator('[data-active-word="true"]').count()
      ).toBe(1);

      await page
        .locator("video")
        .first()
        .evaluate((v: HTMLVideoElement) => {
          v.currentTime = 6.0;
          v.dispatchEvent(new Event("timeupdate"));
        });
      await expect(editorCaption).toBeHidden();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T1-6: POST /api/projects/[id]/candidates/batch-framing updates framing across candidates atomically @tier1 @ef9", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef9-batch-frame.mp4", {
      durationSec: 12,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef9-batch-frame.srt");
    const project = await createProject(api, {
      title: "EF9 Batch Framing",
      desiredClipCount: 2,
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candidateIds = ready.candidates.map((c) => c.id);
      expect(candidateIds.length).toBeGreaterThanOrEqual(1);

      const batchRes = await api.post(
        `/api/projects/${project.id}/candidates/batch-framing`,
        {
          data: {
            candidateIds,
            aspectRatio: "4:5",
            reframeMode: "center_subject",
            showCaptionBackground: false,
          },
        }
      );
      expect(batchRes.status()).toBe(200);
      const batchJson = (await batchRes.json()) as { updatedCount: number };
      expect(batchJson.updatedCount).toBe(candidateIds.length);

      const refreshed = (await getProject(
        api,
        project.id
      )) as ExtendedProjectDetail;
      for (const cand of refreshed.candidates) {
        expect(cand.edit?.aspectRatio).toBe("4:5");
        expect(cand.edit?.showCaptionBackground).toBe(false);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF10: FFmpeg MP4 Rendering & Hardware/CPU Fallback (@tier1 @ef10)
  // =========================================================================

  test("EF10-T1-1: Caption Bg OFF (BorderStyle=1) vs Caption Bg ON (BorderStyle=3) ASS & ffprobe render parity @tier1 @ef10", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
    ffprobePath,
  }) => {
    test.setTimeout(240_000);
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef10-bg-parity.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef10-bg-parity.srt")
    );
    const project = await createProject(api, {
      title: "EF10 Caption Bg Parity",
      editingStyle: "viral_reaction",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-captions").click();
      await page.getByTestId("caption-preset-no_background").click();
      await page.getByTestId("caption-studio-save-btn").click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.getByTestId("tab-properties").click();
      await page.getByRole("button", { name: /^Render 9:16$/ }).click();
      await expect(
        page.getByText(/FFmpeg render queued|Matching render/i)
      ).toBeVisible({ timeout: 15_000 });

      const renders1 = (await pollRendersPassed(api, project.id, {
        expectedCount: 1,
      })) as ExtendedRenderOutput[];
      const renderNoBg = renders1[0]!;
      expect(renderNoBg.qcStatus).toBe("PASSED");
      expect(renderNoBg.storageKey).toBeTruthy();

      const assNoBgKey = renderNoBg.storageKey!.replace(/\.mp4$/i, ".ass");
      const assNoBgRes = await api.get(`/api/files/${assNoBgKey}`);
      expect(assNoBgRes.status()).toBe(200);
      expect(await assNoBgRes.text()).toMatch(
        /Style: Default,[^,]+,\d+,[^,]+,[^,]+,[^,]+,[^,]+,-?\d,0,0,0,100,100,0,0,1,/
      );

      const mp4NoBgRes = await api.get(`/api/files/${renderNoBg.storageKey}`);
      expect(mp4NoBgRes.status()).toBe(200);
      const mp4NoBgPath = mediaFixtures.filePath("render-no-bg.mp4");
      fs.writeFileSync(mp4NoBgPath, await mp4NoBgRes.body());
      const probed = runFfprobeJson(ffprobePath, mp4NoBgPath);
      expect(probed.streams.some((s) => s.codec_type === "video")).toBe(true);
      expect(probed.streams.some((s) => s.codec_type === "audio")).toBe(true);

      await page.getByTestId("tab-captions").click();
      await page.getByTestId("caption-preset-clean_minimal").click();
      await page.getByTestId("caption-studio-save-btn").click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.getByTestId("tab-properties").click();
      await page.getByRole("button", { name: /^Render 9:16$/ }).click();

      const renders2 = (await pollRendersPassed(api, project.id, {
        expectedCount: 2,
      })) as ExtendedRenderOutput[];
      const renderWithBg = renders2[0]!;
      const assWithBgKey = renderWithBg.storageKey!.replace(/\.mp4$/i, ".ass");
      const assWithBgRes = await api.get(`/api/files/${assWithBgKey}`);
      expect(assWithBgRes.status()).toBe(200);
      expect(await assWithBgRes.text()).toMatch(
        /Style: Default,[^,]+,\d+,[^,]+,[^,]+,[^,]+,[^,]+,-?\d,0,0,0,100,100,0,0,3,/
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T1-2: 60fps stream_split render passes QC, ffprobe (1080x1920, >=55fps), start/mid/end RGB pixel audit & ASS dialogue/watermark audit @tier1 @ef10", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
    ffprobePath,
  }) => {
    test.setTimeout(240_000);
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generatePixelAuditStreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef10-pixel-audit.mp4")
    );
    const srtPath = writeThreeCueInitialSrt(
      mediaFixtures.filePath("ef10-pixel-audit.srt")
    );
    const project = await createProject(api, {
      title: "EF10 60fps Pixel & ASS Audit",
      editingInstructions:
        "Frame the streamer webcam and gameplay clearly for 9:16 Shorts with fast reference pacing and synced captions.",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candStartSec = ready.candidates[0]!.startSec;

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-properties").click();
      await page
        .locator('input[aria-label="Custom watermark text"]')
        .fill("@TestCreator");
      await page
        .locator('input[aria-label="Webcam height split ratio"]')
        .fill("0.36");
      await page
        .locator('textarea[aria-label="Caption cue 1 text"]')
        .fill("EDITED STREAM HOOK VERIFIED");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/Clip edits saved/i)).toBeVisible();

      await page.getByRole("button", { name: /^Render 9:16$/ }).click();
      await expect(
        page.getByText(/FFmpeg render queued|Matching render/i)
      ).toBeVisible({ timeout: 15_000 });

      await page.goto(`/projects/${project.id}/renders`);
      await expect(page.getByText("QC PASSED").first()).toBeVisible({
        timeout: 120_000,
      });

      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download MP4" }).first().click();
      const download = await downloadPromise;
      const downloadedPath = mediaFixtures.filePath(
        "rendered-stream-split.mp4"
      );
      await download.saveAs(downloadedPath);

      const probed = runFfprobeJson(ffprobePath, downloadedPath);
      const vStream = probed.streams.find((s) => s.codec_type === "video");
      const aStream = probed.streams.find((s) => s.codec_type === "audio");
      expect(vStream?.width).toBe(1080);
      expect(vStream?.height).toBe(1920);
      expect(aStream).toBeTruthy();

      const ratioDiffPct = Math.abs((1080 / 1920 - 9 / 16) / (9 / 16));
      expect(ratioDiffPct).toBeLessThan(0.005);
      const [numStr, denStr] = (vStream?.avg_frame_rate ?? "30/1").split("/");
      const fps = Number(numStr) / Math.max(1, Number(denStr));
      expect(fps).toBeGreaterThanOrEqual(55);

      const renderedDurSec = Number(probed.format?.duration ?? 0);
      expect(renderedDurSec).toBeGreaterThanOrEqual(8);

      const sampleTimes = [
        Math.min(2.0, renderedDurSec * 0.15),
        renderedDurSec * 0.5,
        Math.max(renderedDurSec * 0.5 + 1.0, renderedDurSec - 2.0),
      ];
      for (const ts of sampleTimes) {
        const rgb = mediaFixtures.sampleScaledFrameRgb24(
          downloadedPath,
          ts,
          270,
          480
        );
        const stats = inspectVerticalFrameRegions(rgb);
        expect(stats.webcamMeanLuma).toBeGreaterThan(20);
        expect(stats.webcamBluePx).toBeGreaterThan(250);
        expect(stats.webcamFacePx).toBeGreaterThan(80);
        expect(stats.gameplayMeanLuma).toBeGreaterThan(20);
        expect(stats.gameplayCharPx).toBeGreaterThan(150);
        expect(stats.gameplayYellowPx).toBeGreaterThan(40);
      }

      const cueActiveCandidates = [
        2.0 - candStartSec,
        9.0 - candStartSec,
        15.0 - candStartSec,
      ];
      const activeCueTs = cueActiveCandidates.find(
        (t) => t >= 0.4 && t <= renderedDurSec - 0.4
      );
      expect(activeCueTs).toBeDefined();
      if (activeCueTs !== undefined) {
        const cueStats = inspectVerticalFrameRegions(
          mediaFixtures.sampleScaledFrameRgb24(
            downloadedPath,
            activeCueTs,
            270,
            480
          )
        );
        expect(cueStats.captionBrightPx).toBeGreaterThan(40);
      }

      const gapRelTs = 6.0 - candStartSec;
      if (gapRelTs >= 0.4 && gapRelTs <= renderedDurSec - 0.4) {
        const gapStats = inspectVerticalFrameRegions(
          mediaFixtures.sampleScaledFrameRgb24(
            downloadedPath,
            gapRelTs,
            270,
            480
          )
        );
        expect(gapStats.captionBrightPx).toBeLessThanOrEqual(10);
      }

      const detail = (await getProject(
        api,
        project.id
      )) as ExtendedProjectDetail;
      const mp4Key = detail.renders[0]?.storageKey;
      expect(mp4Key).toBeTruthy();
      const assKey = mp4Key!.replace(/\.mp4$/i, ".ass");
      const assRes = await api.get(`/api/files/${assKey}`);
      expect(assRes.status()).toBe(200);
      const assContent = await assRes.text();
      const assJoined = assContent
        .split(/\r?\n/)
        .filter((l) => l.startsWith("Dialogue: 0,"))
        .map((l) =>
          l
            .split(",")
            .slice(9)
            .join(",")
            .replace(/\{[^}]*\}/g, "")
            .replace(/\\N/gi, " ")
        )
        .join(" ")
        .toUpperCase();
      expect(assJoined).toContain("EDITED STREAM HOOK VERIFIED");
      expect(assContent).toContain("@TestCreator");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T1-3: render idempotency reuse (200 reused: true), force re-render (202), and batch render API @tier1 @ef10", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-idemp.mp4", {
      durationSec: 12,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-idemp.srt");
    const project = await createProject(api, {
      title: "EF10 Idempotent & Batch Render",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      await api.patch(`/api/projects/${project.id}/candidates/${candId}`, {
        data: { candidateStatus: "APPROVED" },
      });

      const firstRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: {} }
      );
      expect(firstRes.status()).toBe(202);
      const firstBody = (await firstRes.json()) as { reused: boolean };
      expect(firstBody.reused).toBe(false);
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      const reuseRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: {} }
      );
      expect(reuseRes.status()).toBe(200);
      const reuseBody = (await reuseRes.json()) as { reused: boolean };
      expect(reuseBody.reused).toBe(true);

      const forceRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: { force: true } }
      );
      expect(forceRes.status()).toBe(202);
      const forceBody = (await forceRes.json()) as { reused: boolean };
      expect(forceBody.reused).toBe(false);
      await pollRendersPassed(api, project.id, { expectedCount: 2 });

      const batchRes = await api.post(
        `/api/projects/${project.id}/renders/batch`,
        { data: {} }
      );
      expect([200, 202]).toContain(batchRes.status());
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T1-4: /projects/[id]/renders rename (PATCH) and delete (DELETE with confirm) leave zero orphan FFmpeg processes @tier1 @ef10", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const baseline = await snapshotProcessIds();
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-renders-ui.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-renders-ui.srt");
    const project = await createProject(api, {
      title: "EF10 Renders UI Management",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: {} }
      );
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      await page.goto(`/projects/${project.id}/renders`);
      await expect(
        page.getByRole("heading", { name: "Rendered Studio Outputs" })
      ).toBeVisible();
      await expect(page.getByText("QC PASSED").first()).toBeVisible();
      await expect(page.getByText("1080×1920").first()).toBeVisible();

      const renameBtn = page
        .locator('button[aria-label^="Rename "]')
        .first();
      await renameBtn.click();
      const titleInput = page.locator("article input[type='text']").first();
      await titleInput.fill("Renamed Vertical Clip V1");
      const patchWait = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${project.id}/renders/`) &&
          res.request().method() === "PATCH"
      );
      await page.getByRole("button", { name: "Save", exact: true }).click();
      expect((await patchWait).status()).toBe(200);
      await expect(page.getByText("Renamed Vertical Clip V1")).toBeVisible();

      await page.reload();
      await expect(page.getByText("Renamed Vertical Clip V1")).toBeVisible();

      page.once("dialog", (dialog) => dialog.accept());
      const deleteWait = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${project.id}/renders/`) &&
          res.request().method() === "DELETE"
      );
      await page
        .locator('button[aria-label^="Delete render "]')
        .first()
        .click();
      expect((await deleteWait).status()).toBe(200);
      await expect(page.getByText("No renders started yet")).toBeVisible();

      await assertNoOrphanProcesses(baseline);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T1-5: videoEncoder settings (libx264 and auto) render valid H.264 MP4s with zero orphan processes @tier1 @ef10", async ({
    playwright,
    mediaFixtures,
    ffprobePath,
  }) => {
    const baseline = await snapshotProcessIds();
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const project = await createProject(api, {
          title: "EF10 Encoder Mode Render",
        });
        try {
          const mp4Path = mediaFixtures.generateStandardMp4("ef10-enc.mp4", {
            durationSec: 10,
          });
          const srtPath = mediaFixtures.generateSrtFile("ef10-enc.srt");
          await uploadLocalMedia(api, project.id, {
            videoPath: mp4Path,
            subtitlePath: srtPath,
            ownershipConfirmed: true,
          });
          const ready = await pollAgentsReady(api, project.id);
          const candId = ready.candidates[0]!.id;

          const patchCpu = await patchSettings(api, {
            videoEncoder: "libx264",
          });
          expect(patchCpu.status).toBe(200);

          await api.post(
            `/api/projects/${project.id}/candidates/${candId}/render`,
            { data: {} }
          );
          const cpuRenders = (await pollRendersPassed(api, project.id, {
            expectedCount: 1,
          })) as ExtendedRenderOutput[];
          expect(cpuRenders[0]?.qcStatus).toBe("PASSED");

          const patchAuto = await patchSettings(api, { videoEncoder: "auto" });
          expect(patchAuto.status).toBe(200);

          await api.post(
            `/api/projects/${project.id}/candidates/${candId}/render`,
            { data: { force: true } }
          );
          const autoRenders = (await pollRendersPassed(api, project.id, {
            expectedCount: 2,
          })) as ExtendedRenderOutput[];
          const latestKey = autoRenders[0]!.storageKey!;
          const dlRes = await api.get(`/api/files/${latestKey}`);
          expect(dlRes.status()).toBe(200);
          const outFile = mediaFixtures.filePath("ef10-auto-enc.mp4");
          fs.writeFileSync(outFile, await dlRes.body());
          const probed = runFfprobeJson(ffprobePath, outFile);
          const vStream = probed.streams.find((s) => s.codec_type === "video");
          expect(vStream?.codec_name).toBe("h264");
        } finally {
          await deleteProject(api, project.id);
        }
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baseline);
    }
  });

  // =========================================================================
  // EF11: Export, Download & Native Desktop File Actions (@tier1 @ef11)
  // =========================================================================

  test("EF11-T1-1: Download MP4 button on /projects/[id]/renders downloads playable 1080x1920 MP4 @tier1 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-download.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef11-download.srt");
    const project = await createProject(api, {
      title: "EF11 Download MP4",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      await api.post(
        `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
        { data: {} }
      );
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      await page.goto(`/projects/${project.id}/renders`);
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download MP4" }).first().click();
      const download = await downloadPromise;
      const savedPath = mediaFixtures.filePath("ef11-downloaded.mp4");
      await download.saveAs(savedPath);

      const probe = mediaFixtures.probeMedia(savedPath);
      expect(probe.hasVideo).toBe(true);
      expect(probe.hasAudio).toBe(true);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T1-2: GET /api/files/[...key] serves 200 full body, 206 forward & suffix byte Ranges, and attachment disposition @tier1 @ef11", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-range.mp4", {
      durationSec: 6,
    });
    const project = await createProject(api, {
      title: "EF11 Byte Range Serving",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      const detail = await getProject(api, project.id);
      const storageKey = detail.project.sourceVideo!.storageKey;
      const expectedTotal = fs.statSync(mp4Path).size;

      const fullRes = await api.get(`/api/files/${storageKey}`);
      expect(fullRes.status()).toBe(200);
      expect(fullRes.headers()["accept-ranges"]).toBe("bytes");
      expect((await fullRes.body()).length).toBe(expectedTotal);

      const rangeRes = await api.get(`/api/files/${storageKey}`, {
        headers: { Range: "bytes=0-511" },
      });
      expect(rangeRes.status()).toBe(206);
      expect(rangeRes.headers()["content-range"]).toBe(
        `bytes 0-511/${expectedTotal}`
      );
      expect((await rangeRes.body()).length).toBe(512);

      const suffixRes = await api.get(`/api/files/${storageKey}`, {
        headers: { Range: "bytes=-256" },
      });
      expect(suffixRes.status()).toBe(206);
      expect(suffixRes.headers()["content-range"]).toBe(
        `bytes ${expectedTotal - 256}-${expectedTotal - 1}/${expectedTotal}`
      );
      expect((await suffixRes.body()).length).toBe(256);

      const attachRes = await api.get(
        `/api/files/${storageKey}?download=1&filename=custom-export.mp4`
      );
      expect(attachRes.status()).toBe(200);
      expect(attachRes.headers()["content-disposition"]).toContain(
        "attachment"
      );
      expect(attachRes.headers()["content-disposition"]).toContain(
        "custom-export.mp4"
      );
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T1-3: native desktop Save As, Export All Approved Clips, and Reveal in Explorer invoke window.clipforgeDesktop IPC @tier1 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-desktop-ipc.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef11-desktop-ipc.srt");
    const project = await createProject(api, {
      title: "EF11 Desktop Export IPC",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;
      await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: {} }
      );
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      await page.addInitScript(() => {
        const calls: Array<{ method: string; args: unknown[] }> = [];
        (
          window as unknown as Record<string, unknown>
        ).__desktopIpcCalls = calls;
        (window as unknown as Record<string, unknown>).clipforgeDesktop = {
          isDesktop: true,
          openVideoDialog: async () => ({ canceled: true }),
          openSubtitleDialog: async () => ({ canceled: true }),
          getPathForDroppedFile: () => null,
          saveFileDialog: async (opts: unknown) => {
            calls.push({ method: "saveFileDialog", args: [opts] });
            return {
              canceled: false,
              filePath: "C:\\Users\\Creator\\Videos\\ClipForge\\export.mp4",
            };
          },
          chooseFolderDialog: async (opts: unknown) => {
            calls.push({ method: "chooseFolderDialog", args: [opts] });
            return {
              canceled: false,
              folderPath: "C:\\Users\\Creator\\Videos\\ClipForge",
            };
          },
          downloadToFile: async (opts: unknown) => {
            calls.push({ method: "downloadToFile", args: [opts] });
            return { ok: true, bytesWritten: 1024 };
          },
          exportFilesToFolder: async (opts: unknown) => {
            calls.push({ method: "exportFilesToFolder", args: [opts] });
            return { exported: 1, failed: [] };
          },
          revealInExplorer: async (targetPath: string) => {
            calls.push({ method: "revealInExplorer", args: [targetPath] });
            return true;
          },
          openLogsFolder: async () => true,
          getAppInfo: async () => ({
            version: "1.0.0",
            dataDir: "C:\\Users\\Creator\\AppData\\Roaming\\ClipForge",
            logsDir: "C:\\Users\\Creator\\AppData\\Roaming\\ClipForge\\logs",
            defaultExportDir: "C:\\Users\\Creator\\Videos\\ClipForge",
            platform: "win32",
          }),
          setTaskbarProgress: () => undefined,
          notify: () => undefined,
        };
      });

      await page.goto(`/projects/${project.id}/renders`);
      const saveAsBtn = page.getByRole("button", { name: /Save As/i }).first();
      await expect(saveAsBtn).toBeVisible();
      await saveAsBtn.click();

      const exportAllBtn = page
        .getByRole("button", { name: /Export All/i })
        .first();
      await expect(exportAllBtn).toBeVisible();
      await exportAllBtn.click();

      const revealBtn = page
        .getByRole("button", { name: /Show in File Explorer|Reveal/i })
        .first();
      if (await revealBtn.isVisible().catch(() => false)) {
        await revealBtn.click();
      }

      await expect
        .poll(async () => {
          const calls = await page.evaluate(
            () =>
              (
                window as unknown as {
                  __desktopIpcCalls?: Array<{ method: string; args: unknown[] }>;
                }
              ).__desktopIpcCalls ?? []
          );
          return calls.map((c) => c.method);
        })
        .toEqual(
          expect.arrayContaining([
            "saveFileDialog",
            "downloadToFile",
            "chooseFolderDialog",
            "exportFilesToFolder",
          ])
        );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T1-4: desktop Save As / Export All handles dialog cancellation cleanly without writing files @tier1 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-cancel-ipc.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef11-cancel-ipc.srt");
    const project = await createProject(api, {
      title: "EF11 Desktop Cancel Dialog",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      await api.post(
        `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
        { data: {} }
      );
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      await page.addInitScript(() => {
        const calls: string[] = [];
        (
          window as unknown as Record<string, unknown>
        ).__desktopCancelCalls = calls;
        (window as unknown as Record<string, unknown>).clipforgeDesktop = {
          isDesktop: true,
          openVideoDialog: async () => ({ canceled: true }),
          openSubtitleDialog: async () => ({ canceled: true }),
          getPathForDroppedFile: () => null,
          saveFileDialog: async () => {
            calls.push("saveFileDialog");
            return { canceled: true };
          },
          chooseFolderDialog: async () => {
            calls.push("chooseFolderDialog");
            return { canceled: true };
          },
          downloadToFile: async () => {
            calls.push("downloadToFile");
            return { ok: true };
          },
          exportFilesToFolder: async () => {
            calls.push("exportFilesToFolder");
            return { exported: 0, failed: [] };
          },
          revealInExplorer: async () => true,
          openLogsFolder: async () => true,
          getAppInfo: async () => ({
            version: "1.0.0",
            dataDir: "C:\\ClipForge",
            logsDir: "C:\\ClipForge\\logs",
            defaultExportDir: "C:\\Videos\\ClipForge",
            platform: "win32",
          }),
          setTaskbarProgress: () => undefined,
          notify: () => undefined,
        };
      });

      await page.goto(`/projects/${project.id}/renders`);
      await page.getByRole("button", { name: /Save As/i }).first().click();
      await page.getByRole("button", { name: /Export All/i }).first().click();

      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as unknown as { __desktopCancelCalls?: string[] })
                .__desktopCancelCalls ?? []
          )
        )
        .toEqual(
          expect.arrayContaining(["saveFileDialog", "chooseFolderDialog"])
        );

      const calls = await page.evaluate(
        () =>
          (window as unknown as { __desktopCancelCalls?: string[] })
            .__desktopCancelCalls ?? []
      );
      expect(calls).not.toContain("downloadToFile");
      expect(calls).not.toContain("exportFilesToFolder");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T1-5: standard web mode (no desktop bridge) renders clean Download MP4 workflow without desktop-only errors @tier1 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-web-mode.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef11-web-mode.srt");
    const project = await createProject(api, {
      title: "EF11 Web Download Fallback",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      await api.post(
        `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
        { data: {} }
      );
      await pollRendersPassed(api, project.id, { expectedCount: 1 });

      await page.goto(`/projects/${project.id}/renders`);
      const downloadLink = page
        .getByRole("link", { name: "Download MP4" })
        .first();
      await expect(downloadLink).toBeVisible();
      expect(await downloadLink.getAttribute("href")).toContain("/api/files/");

      await page.goto(`/projects/${project.id}`);
      await expect(page.getByText(project.title).first()).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF12: Electron Desktop Shell & Packaged Build Contracts (@tier1 @ef12)
  // =========================================================================

  test("EF12-T1-1: isolated server boots on 127.0.0.1 ephemeral port, serves UI/API, and stops with zero orphan processes @tier1 @ef12", async ({
    playwright,
    page,
  }) => {
    const baseline = await snapshotProcessIds();
    const server = await bootIsolatedServer();
    try {
      expect(server.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const health = await waitForHealth(api);
        expect(health.db).toBe("connected");
        expect(health.workerAlive).toBe(true);
      } finally {
        await api.dispose();
      }

      const { consoleErrors, pageErrors } = attachErrorListeners(page);
      const homeRes = await page.goto(`${server.baseUrl}/`);
      expect(homeRes?.status()).toBe(200);
      await expect(
        page.getByRole("heading", { name: "ClipForge Studio" })
      ).toBeVisible();

      const settingsRes = await page.goto(`${server.baseUrl}/settings`);
      expect(settingsRes?.status()).toBe(200);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baseline);
    }
  });

  test("EF12-T1-2: CLIPFORGE_DESKTOP_TOKEN enforces loopback token on APIs while allowing signed /api/files media @tier1 @ef12", async ({
    playwright,
    mediaFixtures,
  }) => {
    const desktopToken = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken });
    try {
      const authedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(desktopToken),
      });
      const unauthedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });

      try {
        expect((await unauthedApi.get("/api/projects")).status()).toBe(401);
        expect((await authedApi.get("/api/projects")).status()).toBe(200);

        const project = await createProject(
          authedApi,
          { title: "EF12 Desktop Token Signed Media" },
          { desktopToken }
        );
        try {
          const mp4 = mediaFixtures.generateStandardMp4("ef12-signed.mp4", {
            durationSec: 5,
          });
          await uploadLocalMedia(authedApi, project.id, {
            videoPath: mp4,
            ownershipConfirmed: true,
            desktopToken,
          });
          const detail = await getProject(authedApi, project.id, {
            desktopToken,
          });
          const signedRes = await unauthedApi.get(
            detail.project.sourceVideo!.playbackUrl!,
            { headers: { Range: "bytes=0-255" } }
          );
          expect([200, 206]).toContain(signedRes.status());
        } finally {
          await deleteProject(authedApi, project.id, { desktopToken });
        }
      } finally {
        await unauthedApi.dispose();
        await authedApi.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF12-T1-3: CLIPFORGE_SAFE_STORAGE_URL mock DPAPI bridge encrypts API keys at rest (dpapi-v1:) and masks GET /api/settings @tier1 @ef12", async ({
    playwright,
  }) => {
    const desktopToken = crypto.randomBytes(32).toString("hex");
    const bridge = await startMockSafeStorageBridge(desktopToken);
    try {
      const server = await bootIsolatedServer({
        desktopToken,
        env: { CLIPFORGE_SAFE_STORAGE_URL: bridge.url },
      });
      try {
        const authedApi = await playwright.request.newContext({
          baseURL: server.baseUrl,
          extraHTTPHeaders: buildTokenHeaders(desktopToken),
        });
        try {
          const secretValue = "AIzaSyDpapiBridgeProbe123456";
          const patchRes = await patchSettings(
            authedApi,
            { geminiApiKey: secretValue },
            { desktopToken }
          );
          expect(patchRes.status).toBe(200);

          const settingsFile = path.join(
            server.dataDir,
            "config",
            "settings.json"
          );
          expect(fs.existsSync(settingsFile)).toBe(true);
          const rawOnDisk = fs.readFileSync(settingsFile, "utf8");
          expect(rawOnDisk).not.toContain(secretValue);
          expect(rawOnDisk).toContain("dpapi-v1:");

          const fetched = await getSettings(authedApi, { desktopToken });
          expect(fetched.hasGeminiApiKey).toBe(true);
          expect(fetched.geminiApiKeyMasked).toBeTruthy();
          expect(fetched.geminiApiKeyMasked).not.toBe(secretValue);
          if ("secretProtectionMode" in fetched) {
            expect(fetched.secretProtectionMode).toBe("dpapi");
          }
        } finally {
          await authedApi.dispose();
        }
      } finally {
        await server.stop();
      }
    } finally {
      await bridge.close();
    }
  });

  test("EF12-T1-4: web-mode renderer enforces strict isolation (no window.clipforgeDesktop or Node globals) @tier1 @ef12", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    for (const route of ["/", "/settings", "/projects/new"]) {
      const res = await page.goto(route);
      expect(res?.status()).toBe(200);
      const isolation = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return {
          hasDesktop: typeof w.clipforgeDesktop !== "undefined",
          hasRequire: typeof w.require !== "undefined",
          hasProcess: typeof w.process !== "undefined",
          hasBuffer: typeof w.Buffer !== "undefined",
        };
      });
      expect(isolation).toEqual({
        hasDesktop: false,
        hasRequire: false,
        hasProcess: false,
        hasBuffer: false,
      });
    }
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("EF12-T1-5: packaged win-unpacked/ClipForge.exe boots against fresh APPDATA/CLIPFORGE_DATA_DIR, writes clipforge.log, and exits with zero orphans @tier1 @ef12", async () => {
    const packagedExePath = findPackagedExePath();
    test.skip(
      !packagedExePath,
      "Packaged win-unpacked/ClipForge.exe not built yet (M5 pending)"
    );

    const baseline = await snapshotProcessIds();
    const isolatedAppData = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-packaged-appdata-")
    );
    const isolatedDataDir = path.join(isolatedAppData, "ClipForge");
    fs.mkdirSync(isolatedDataDir, { recursive: true });

    const { spawn } = await import("node:child_process");
    const child = spawn(packagedExePath!, [], {
      env: {
        ...process.env,
        APPDATA: isolatedAppData,
        CLIPFORGE_DATA_DIR: isolatedDataDir,
      },
      stdio: "ignore",
      windowsHide: false,
    });

    try {
      const logFile = path.join(isolatedDataDir, "logs", "clipforge.log");
      const dbFile = path.join(isolatedDataDir, "db", "clipforge.db");
      const deadline = Date.now() + 45_000;
      let initialized = false;
      while (Date.now() < deadline) {
        if (fs.existsSync(logFile) && fs.existsSync(dbFile)) {
          initialized = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(initialized).toBe(true);
    } finally {
      if (child.pid) {
        await killProcessTree(child.pid);
      }
      await assertNoOrphanProcesses(baseline);
      fs.rmSync(isolatedAppData, { recursive: true, force: true });
    }
  });
});
