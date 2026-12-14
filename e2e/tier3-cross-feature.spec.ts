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
  importLocalPath,
  patchSettings,
  pollAgentsReady,
  pollRendersPassed,
  pollUntilJobTerminal,
  retryJob,
  uploadLocalMedia,
  waitForHealth,
  type AgentTaskDto,
  type AgentWorkflowRunDto,
  type ClipCandidateDto,
  type ProcessingJobDto,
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

interface ExtendedTranscriptSegment extends TranscriptSegmentDto {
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
  videoCodec?: string | null;
  audioCodec?: string | null;
}

interface ExtendedAgentWorkflowRun extends AgentWorkflowRunDto {
  tasks: AgentTaskDto[];
}

interface ExtendedProjectDetail extends ProjectDetailResponse {
  transcriptSegments: ExtendedTranscriptSegment[];
  candidates: ExtendedClipCandidate[];
  renders: ExtendedRenderOutput[];
  latestWorkflowRun: ExtendedAgentWorkflowRun | null;
}

function attachErrorListeners(
  page: Page,
  opts: { allowHttpStatuses?: number[] } = {}
): {
  consoleErrors: string[];
  pageErrors: string[];
} {
  const allowedPattern =
    opts.allowHttpStatuses && opts.allowHttpStatuses.length > 0
      ? new RegExp(
          `Failed to load resource: the server responded with a status of (${opts.allowHttpStatuses.join("|")})`,
          "i"
        )
      : null;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      if (allowedPattern && allowedPattern.test(txt)) {
        return;
      }
      consoleErrors.push(txt);
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

function collectFiles(dirPath: string): Array<{ path: string; size: number }> {
  if (!fs.existsSync(dirPath)) return [];
  const files: Array<{ path: string; size: number }> = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (entry.isFile()) {
      files.push({ path: full, size: fs.statSync(full).size });
    }
  }
  return files;
}

function removeDirSafe(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (let i = 0; i < 6; i += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      // Retry on transient Windows file lock
    }
  }
}

function readSecretsValues(configDir: string): string[] {
  const secretsPath = path.join(configDir, "secrets.json");
  if (!fs.existsSync(secretsPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(secretsPath, "utf8")) as Record<
      string,
      unknown
    >;
    const candidates = [
      parsed.AUTH_SECRET,
      parsed.authSecret,
      parsed.STORAGE_SIGNING_SECRET,
      parsed.storageSigningSecret,
    ];
    return candidates.filter(
      (v): v is string => typeof v === "string" && v.length > 0
    );
  } catch {
    return [];
  }
}

function inspectStreamerVerticalFrame(rgb: Buffer) {
  const w = 270;
  const h = 480;
  let webcamBluePx = 0;
  let webcamFacePx = 0;
  let webcamLumaSum = 0;
  let webcamCount = 0;

  const topY1 = Math.floor(h * 0.05);
  const topY2 = Math.floor(h * 0.3);
  for (let y = topY1; y < topY2; y += 1) {
    for (let x = 10; x < w - 10; x += 1) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      webcamLumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      webcamCount += 1;
      if (b > r + 25 && b > 130) webcamBluePx += 1;
      if (r > 180 && g > 130 && g < 200 && b < 165) webcamFacePx += 1;
    }
  }

  let gameplayCharPx = 0;
  let gameplayLumaSum = 0;
  let gameplayCount = 0;
  let captionBrightPx = 0;

  const botY1 = Math.floor(h * 0.4);
  const botY2 = Math.floor(h * 0.95);
  const capY1 = Math.floor(h * 0.76);
  const capY2 = Math.floor(h * 0.96);
  for (let y = botY1; y < botY2; y += 1) {
    for (let x = 10; x < w - 10; x += 1) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      gameplayLumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      gameplayCount += 1;
      if (r > 195 && b > 105 && g < 115) gameplayCharPx += 1;
      if (
        y >= capY1 &&
        y < capY2 &&
        r > 205 &&
        g > 185 &&
        (b < 110 || b > 210)
      ) {
        captionBrightPx += 1;
      }
    }
  }

  return {
    webcamBluePx,
    webcamFacePx,
    webcamMeanLuma: webcamLumaSum / Math.max(1, webcamCount),
    gameplayCharPx,
    gameplayMeanLuma: gameplayLumaSum / Math.max(1, gameplayCount),
    captionBrightPx,
  };
}

function generateDetectorCompliantStreamerMp4(
  ffmpegExe: string,
  outPath: string
): string {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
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
      "-preset",
      "ultrafast",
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
    { stdio: "pipe", windowsHide: true }
  );
  return outPath;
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

function findPackagedExePath(): string | null {
  const candidates = [
    process.env.E2E_ELECTRON_EXE,
    process.env.E2E_PACKAGED_EXE,
    process.env.CLIPFORGE_PACKAGED_EXE,
    path.resolve(process.cwd(), "dist", "win-unpacked", "ClipForge.exe"),
    path.resolve(process.cwd(), "release", "win-unpacked", "ClipForge.exe"),
  ].filter((p): p is string => Boolean(p && p.trim().length > 0));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

test.describe("Tier 3 Pairwise Cross-Feature Combinations (EF1–EF12) @tier3", () => {
  test("T3-P1 (EF1 x EF2): resilient fallback config + custom CLIPFORGE_DATA_DIR auto-initializes SQLite WAL and persists projects across restart @tier3 @ef1 @ef2", async ({
    playwright,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-t3-p1-")
    );

    try {
      let projectId = "";
      let initialSecrets: string[] = [];

      const server1 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
        allowDegraded: true,
        env: {
          TRANSCRIPT_PROVIDER: "invalid-token-value",
          AGENT_PROVIDER: "bogus-agent-value",
        },
      });
      try {
        const api1 = await playwright.request.newContext({
          baseURL: server1.baseUrl,
        });
        try {
          const healthRes = await api1.get("/api/health");
          expect([200, 503]).toContain(healthRes.status());
          const health = (await healthRes.json()) as {
            db: string;
            transcriptProvider: string;
            warnings?: string[];
          };
          expect(health.db).toBe("connected");
          expect(["whisper-local", "dev"]).toContain(health.transcriptProvider);
          expect(Array.isArray(health.warnings)).toBe(true);
          expect(health.warnings!.length).toBeGreaterThanOrEqual(1);

          const dbFile = path.join(sharedDataDir, "db", "clipforge.db");
          expect(fs.existsSync(dbFile)).toBe(true);
          const dbHeader = fs.readFileSync(dbFile).subarray(0, 16).toString("utf8");
          expect(dbHeader).toContain("SQLite format 3");

          const logFile = path.join(sharedDataDir, "logs", "clipforge.log");
          expect(fs.existsSync(logFile)).toBe(true);

          initialSecrets = readSecretsValues(path.join(sharedDataDir, "config"));
          expect(initialSecrets.length).toBeGreaterThanOrEqual(2);

          const created = await createProject(api1, {
            title: "T3-P1 SQLite Restart Project",
            editingInstructions: "Persist across degraded-to-clean restart",
          });
          projectId = created.id;

          const patchRes = await api1.patch(`/api/projects/${projectId}`, {
            data: { title: "T3-P1 Renamed Project" },
          });
          expect(patchRes.status()).toBe(200);
        } finally {
          await api1.dispose();
        }
      } finally {
        await server1.stop();
      }

      const server2 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api2 = await playwright.request.newContext({
          baseURL: server2.baseUrl,
        });
        try {
          const health2 = await waitForHealth(api2);
          expect(health2.db).toBe("connected");
          expect(health2.workerAlive).toBe(true);

          const detail = await getProject(api2, projectId);
          expect(detail.project.title).toBe("T3-P1 Renamed Project");

          const persistedSecrets = readSecretsValues(
            path.join(sharedDataDir, "config")
          );
          expect(persistedSecrets).toEqual(initialSecrets);

          await deleteProject(api2, projectId);
        } finally {
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      removeDirSafe(sharedDataDir);
    }
  });

  test("T3-P2 (EF1 x EF5): encrypted API keys in config/settings.json and secrets never leak across /api/health, logs, or /settings DOM @tier3 @ef1 @ef5", async ({
    playwright,
    page,
  }) => {
    const geminiSecret = "AIzaSyPair2Secret9988";
    const openaiSecret = "sk-pair2-secret-7766";
    const server = await bootIsolatedServer({
      env: { GEMINI_API_KEY: "", OPENAI_API_KEY: "" },
    });

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const patched = await patchSettings(api, {
          geminiApiKey: geminiSecret,
          openaiApiKey: openaiSecret,
          agentProvider: "deterministic",
        });
        expect(patched.status).toBe(200);

        const settings = await getSettings(api);
        expect(settings.hasGeminiApiKey).toBe(true);
        expect(settings.hasOpenaiApiKey).toBe(true);

        const settingsGetText = await (await api.get("/api/settings")).text();
        expect(settingsGetText).not.toContain(geminiSecret);
        expect(settingsGetText).not.toContain(openaiSecret);

        const healthText = await (await api.get("/api/health")).text();
        expect(healthText).not.toContain(geminiSecret);
        expect(healthText).not.toContain(openaiSecret);

        const generatedSecrets = readSecretsValues(
          path.join(server.dataDir, "config")
        );
        expect(generatedSecrets.length).toBeGreaterThanOrEqual(2);
        for (const sec of generatedSecrets) {
          expect(sec.length).toBeGreaterThanOrEqual(32);
          expect(healthText).not.toContain(sec);
          expect(settingsGetText).not.toContain(sec);
        }

        const settingsFile = path.join(server.dataDir, "config", "settings.json");
        expect(fs.existsSync(settingsFile)).toBe(true);
        const settingsDisk = fs.readFileSync(settingsFile, "utf8");
        expect(settingsDisk).not.toContain(geminiSecret);
        expect(settingsDisk).not.toContain(openaiSecret);

        const logFile = path.join(server.dataDir, "logs", "clipforge.log");
        if (fs.existsSync(logFile)) {
          const logText = fs.readFileSync(logFile, "utf8");
          expect(logText).not.toContain(geminiSecret);
          expect(logText).not.toContain(openaiSecret);
          for (const sec of generatedSecrets) {
            expect(logText).not.toContain(sec);
          }
        }

        const { consoleErrors, pageErrors } = attachErrorListeners(page);
        await page.goto(`${server.baseUrl}/settings`);
        const domHtml = await page.content();
        expect(domHtml).not.toContain(geminiSecret);
        expect(domHtml).not.toContain(openaiSecret);
        for (const sec of generatedSecrets) {
          expect(domHtml).not.toContain(sec);
        }
        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("T3-P3 (EF2 x EF3): concurrent SQLite WAL reads/writes succeed during active render queue and recover after abrupt server kill @tier3 @ef2 @ef3", async ({
    playwright,
    mediaFixtures,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-t3-p3-")
    );
    const baseline = await snapshotProcessIds();
    const mp4Path = mediaFixtures.generateStandardMp4("t3-p3-wal.mp4", {
      durationSec: 24,
    });
    const srtPath = mediaFixtures.generateSrtFile("t3-p3-wal.srt");
    let mainProjectId = "";
    const tempProjectIds: string[] = [];

    try {
      const server1 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api1 = await playwright.request.newContext({
          baseURL: server1.baseUrl,
        });
        try {
          const proj = await createProject(api1, {
            title: "T3-P3 WAL Concurrency Main",
          });
          mainProjectId = proj.id;

          await uploadLocalMedia(api1, mainProjectId, {
            videoPath: mp4Path,
            subtitlePath: srtPath,
            ownershipConfirmed: true,
          });
          const ready = await pollAgentsReady(api1, mainProjectId);
          const candId = ready.candidates[0]!.id;

          const renderRes = await api1.post(
            `/api/projects/${mainProjectId}/candidates/${candId}/render`,
            { data: { force: true } }
          );
          expect(renderRes.status()).toBe(202);

          // Concurrent SQLite WAL reads and writes while worker writes job progress
          const concurrentCalls = await Promise.all([
            ...Array.from({ length: 6 }, (_, idx) =>
              api1.post("/api/projects", {
                data: { title: `T3-P3 Concurrent ${idx}` },
              })
            ),
            ...Array.from({ length: 6 }, () => api1.get("/api/projects")),
            ...Array.from({ length: 4 }, () => api1.get("/api/health")),
          ]);

          for (const res of concurrentCalls) {
            expect([200, 201]).toContain(res.status());
          }
          for (const res of concurrentCalls.slice(0, 6)) {
            const body = (await res.json()) as { project?: { id: string } };
            if (body.project?.id) tempProjectIds.push(body.project.id);
          }

          // Clean up temp projects before crash test
          for (const id of tempProjectIds) {
            await deleteProject(api1, id);
          }

          // Enqueue fresh render and kill server mid-flight
          const renderCrashRes = await api1.post(
            `/api/projects/${mainProjectId}/candidates/${candId}/render`,
            { data: { force: true } }
          );
          expect([200, 202]).toContain(renderCrashRes.status());
        } finally {
          await api1.dispose();
        }
      } finally {
        await server1.stop();
      }

      await assertNoOrphanProcesses(baseline);

      // Reboot on same SQLite dataDir: stale PROCESSING jobs must recover cleanly
      const server2 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api2 = await playwright.request.newContext({
          baseURL: server2.baseUrl,
        });
        try {
          const health2 = await waitForHealth(api2);
          expect(health2.db).toBe("connected");
          expect(health2.workerAlive).toBe(true);

          const detail = await getProject(api2, mainProjectId);
          for (const job of detail.jobs) {
            if (job.status === "QUEUED" || job.status === "PROCESSING") {
              const term = await pollUntilJobTerminal(
                api2,
                mainProjectId,
                job.id,
                { timeoutMs: 120_000 }
              );
              expect(["SUCCEEDED", "FAILED", "CANCELLED"]).toContain(
                term.status
              );
            }
          }

          const finalDetail = await getProject(api2, mainProjectId);
          expect(
            finalDetail.jobs.some((j) => j.status === "PROCESSING")
          ).toBe(false);

          await deleteProject(api2, mainProjectId);
        } finally {
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      await assertNoOrphanProcesses(baseline);
      removeDirSafe(sharedDataDir);
    }
  });

  test("T3-P4 (EF3 x EF4): CLIPFORGE_DESKTOP_TOKEN blocks unauthenticated job mutations (401) while token client runs, cancels, retries & streams signed media @tier3 @ef3 @ef4", async ({
    playwright,
    mediaFixtures,
  }) => {
    const token = crypto.randomBytes(24).toString("hex");
    const baseline = await snapshotProcessIds();
    const server = await bootIsolatedServer({ desktopToken: token });

    try {
      const unauthedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      const authedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(token),
      });

      try {
        expect(
          (
            await unauthedApi.post("/api/projects", {
              data: { title: "Blocked Unauthed" },
            })
          ).status()
        ).toBe(401);
        expect(
          (await unauthedApi.post("/api/jobs/any-job-id/cancel")).status()
        ).toBe(401);
        expect(
          (await unauthedApi.post("/api/jobs/any-job-id/retry")).status()
        ).toBe(401);
        expect(
          (
            await unauthedApi.post("/api/projects/any-proj-id/agents/start", {
              data: {},
            })
          ).status()
        ).toBe(401);

        const mp4Path = mediaFixtures.generateStandardMp4("t3-p4-token.mp4", {
          durationSec: 30,
        });
        const srtPath = mediaFixtures.generateSrtFile("t3-p4-token.srt");
        const project = await createProject(
          authedApi,
          { title: "T3-P4 Token Job Lifecycle" },
          { desktopToken: token }
        );

        try {
          await uploadLocalMedia(authedApi, project.id, {
            videoPath: mp4Path,
            subtitlePath: srtPath,
            ownershipConfirmed: true,
            desktopToken: token,
          });
          const ready = await pollAgentsReady(authedApi, project.id, {
            desktopToken: token,
          });
          const candId = ready.candidates[0]!.id;

          let cancelledJobId = "";
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const renderRes = await authedApi.post(
              `/api/projects/${project.id}/candidates/${candId}/render`,
              { data: attempt === 0 ? {} : { force: true } }
            );
            expect([200, 202]).toContain(renderRes.status());
            const renderJson = (await renderRes.json()) as {
              job: ProcessingJobDto;
            };
            const cancelHttp = await authedApi.post(
              `/api/jobs/${renderJson.job.id}/cancel`
            );
            expect([200, 409]).toContain(cancelHttp.status());
            if (cancelHttp.status() === 200) {
              const cancelBody = (await cancelHttp.json()) as {
                job: ProcessingJobDto;
              };
              expect(cancelBody.job.status).toBe("CANCELLED");
              cancelledJobId = renderJson.job.id;
              break;
            }
          }

          await assertNoOrphanProcesses(baseline);

          if (cancelledJobId) {
            const retried = await retryJob(authedApi, cancelledJobId, {
              desktopToken: token,
            });
            expect(retried.status).toBe("QUEUED");
            const terminal = await pollUntilJobTerminal(
              authedApi,
              project.id,
              cancelledJobId,
              { desktopToken: token, timeoutMs: 120_000 }
            );
            expect(terminal.status).toBe("SUCCEEDED");
          }

          const detail = await getProject(authedApi, project.id, {
            desktopToken: token,
          });
          const previewUrl =
            detail.renders[0]?.previewUrl ??
            detail.project.sourceVideo?.playbackUrl;
          expect(previewUrl).toBeTruthy();

          const signedRes = await unauthedApi.get(previewUrl!, {
            headers: { Range: "bytes=0-511" },
          });
          expect([200, 206]).toContain(signedRes.status());

          const unsignedPath = new URL(previewUrl!, server.baseUrl).pathname;
          expect([401, 403]).toContain(
            (await unauthedApi.get(unsignedPath)).status()
          );
        } finally {
          await deleteProject(authedApi, project.id, { desktopToken: token });
        }
      } finally {
        await unauthedApi.dispose();
        await authedApi.dispose();
      }
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baseline);
    }
  });

  test("T3-P5 (EF4 x EF5): auto-authenticated desktop UI loads /settings without /login or Sign out while CLIPFORGE_DESKTOP_TOKEN guards /api/settings @tier3 @ef4 @ef5", async ({
    browser,
    baseUrl,
    playwright,
  }) => {
    // Part A: Auto-auth browser navigation to /settings
    const context = await browser.newContext({ baseURL: baseUrl });
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorListeners(page);

    try {
      const res = await page.goto("/settings");
      expect(res?.status()).toBe(200);
      await expect(page).toHaveURL(/\/settings$/);
      await expect(page.locator('button[aria-label="Sign out"]')).toHaveCount(
        0
      );
      await expect(page.getByText(/Transcription/i).first()).toBeVisible();

      const encoderSelect = page
        .locator('select[name*="encoder" i], select[id*="encoder" i]')
        .first();
      if (await encoderSelect.isVisible().catch(() => false)) {
        await encoderSelect.selectOption("libx264");
      } else {
        await page
          .getByLabel(/Video Encoder|Encoder/i)
          .first()
          .selectOption("libx264");
      }
      await page.getByRole("button", { name: /Save Settings|Save/i }).first().click();
      await expect(
        page.getByText(/Settings saved|Saved/i).first()
      ).toBeVisible();

      await page.reload();
      await expect(page).toHaveURL(/\/settings$/);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }

    // Part B: Loopback token guard on /api/settings
    const token = crypto.randomBytes(24).toString("hex");
    const tokenServer = await bootIsolatedServer({ desktopToken: token });
    try {
      const unauthed = await playwright.request.newContext({
        baseURL: tokenServer.baseUrl,
      });
      const authed = await playwright.request.newContext({
        baseURL: tokenServer.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(token),
      });
      try {
        expect((await unauthed.get("/api/settings")).status()).toBe(401);
        expect(
          (
            await unauthed.patch("/api/settings", {
              data: { videoEncoder: "libx264" },
            })
          ).status()
        ).toBe(401);

        const patched = await patchSettings(
          authed,
          { videoEncoder: "libx264" },
          { desktopToken: token }
        );
        expect(patched.status).toBe(200);
        const fetched = await getSettings(authed, { desktopToken: token });
        expect(fetched.videoEncoder).toBe("libx264");
      } finally {
        await unauthed.dispose();
        await authed.dispose();
      }
    } finally {
      await tokenServer.stop();
    }
  });

  test("T3-P6 (EF5 x EF6): settings reconfiguration (dev, deterministic, libx264) drives zero-copy local MP4 + VTT import and render @tier3 @ef5 @ef6", async ({
    playwright,
    mediaFixtures,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const patchRes = await patchSettings(api, {
          transcriptProvider: "dev",
          agentProvider: "deterministic",
          videoEncoder: "libx264",
        });
        expect(patchRes.status).toBe(200);

        const mp4Path = mediaFixtures.generateStandardMp4("t3-p6-vtt.mp4", {
          durationSec: 12,
        });
        const vttPath = mediaFixtures.generateVttFile("t3-p6-vtt.vtt", [
          {
            start: "00:00:00.200",
            end: "00:00:04.500",
            text: "Pair 6 WebVTT opening retention hook.",
          },
          {
            start: "00:00:05.000",
            end: "00:00:11.000",
            text: "Pair 6 second cue verified end to end.",
          },
        ]);

        const project = await createProject(api, {
          title: "T3-P6 Settings x Local VTT",
        });
        try {
          const imported = await importLocalPath(api, project.id, {
            filePath: mp4Path,
            subtitlePath: vttPath,
            copyToLibrary: false,
            ownershipConfirmed: true,
          });
          expect([200, 201, 202]).toContain(imported.status);

          const ready = await pollAgentsReady(api, project.id);
          const joinedTranscript = ready.transcriptSegments
            .map((s) => s.text)
            .join(" ");
          expect(joinedTranscript).toContain("Pair 6 WebVTT opening retention hook");
          expect(ready.candidates.length).toBeGreaterThanOrEqual(1);

          await api.post(
            `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
            { data: {} }
          );
          const renders = (await pollRendersPassed(api, project.id, {
            expectedCount: 1,
          })) as ExtendedRenderOutput[];
          expect(renders[0]?.qcStatus).toBe("PASSED");

          const dlRes = await api.get(renders[0]!.downloadUrl!);
          expect(dlRes.status()).toBe(200);
          const savedPath = mediaFixtures.filePath("t3-p6-rendered.mp4");
          fs.writeFileSync(savedPath, await dlRes.body());
          const probed = mediaFixtures.probeMedia(savedPath);
          expect(probed.videoCodec).toBe("h264");
          expect(probed.audioCodec).toBe("aac");
          expect(probed.durationSec).toBeGreaterThan(1);
        } finally {
          await deleteProject(api, project.id);
        }
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("T3-P7 (EF6 x EF7): zero-copy local MP4 import paired with .srt/.vtt caption sync and /api/whisper/models inspection @tier3 @ef6 @ef7", async ({
    playwright,
    page,
    mediaFixtures,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const modelsRes = await api.get("/api/whisper/models");
        expect(modelsRes.status()).toBe(200);
        const modelsJson = (await modelsRes.json()) as WhisperModelsResponse;
        expect(modelsJson.models.map((m) => m.id)).toEqual(
          expect.arrayContaining(["tiny", "base", "small"])
        );

        const mp4Path = mediaFixtures.generateStandardMp4("t3-p7-zc.mp4", {
          durationSec: 12,
        });
        const sourceSize = fs.statSync(mp4Path).size;
        const srtPath = mediaFixtures.generateSrtFile("t3-p7-init.srt");
        const vttPath = mediaFixtures.generateVttFile("t3-p7-sync.vtt", [
          {
            start: "00:00:00.500",
            end: "00:00:05.000",
            text: "Pair 7 zero-copy VTT replacement cue alpha.",
          },
          {
            start: "00:00:05.500",
            end: "00:00:11.000",
            text: "Pair 7 zero-copy VTT replacement cue beta.",
          },
        ]);

        const beforeStorage = new Set(
          collectFiles(path.join(server.dataDir, "storage")).map((f) => f.path)
        );
        const project = await createProject(api, {
          title: "T3-P7 Zero-Copy x Captions",
        });
        try {
          const imported = await importLocalPath(api, project.id, {
            filePath: mp4Path,
            subtitlePath: srtPath,
            copyToLibrary: false,
            ownershipConfirmed: true,
          });
          expect([200, 201, 202]).toContain(imported.status);
          await pollAgentsReady(api, project.id);

          const newFiles = collectFiles(
            path.join(server.dataDir, "storage")
          ).filter((f) => !beforeStorage.has(f.path));
          const duplicatedSource = newFiles.filter(
            (f) => /\.(mp4|mov|mkv|webm)$/i.test(f.path) && f.size >= sourceSize * 0.95
          );
          expect(duplicatedSource).toEqual([]);

          const { consoleErrors, pageErrors } = attachErrorListeners(page);
          await page.goto(`${server.baseUrl}/projects/${project.id}`);
          await expect(
            page.getByTestId("placeholder-captions-warning")
          ).toBeHidden();

          const vttRes = await api.post(
            `/api/projects/${project.id}/captions/generate`,
            {
              multipart: {
                language: "en",
                subtitle: {
                  name: "t3-p7-sync.vtt",
                  mimeType: "text/vtt",
                  buffer: fs.readFileSync(vttPath),
                },
              },
            }
          );
          expect(vttRes.status()).toBe(200);
          const vttBody = (await vttRes.json()) as {
            provider: string;
            segmentCount: number;
          };
          expect(vttBody.provider).toBe("creator-subtitles");
          expect(vttBody.segmentCount).toBe(2);

          await page.reload();
          await page.getByTestId("tab-transcript").click();
          await expect(
            page.getByText(/Pair 7 zero-copy VTT replacement cue alpha/i).first()
          ).toBeVisible();
          expect(consoleErrors).toEqual([]);
          expect(pageErrors).toEqual([]);
        } finally {
          await deleteProject(api, project.id);
        }
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("T3-P8 (EF7 x EF8): transcript cues flow through 6-agent DAG into tags, suggestions, and emoji-free social captions @tier3 @ef7 @ef8", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("t3-p8-agents.mp4", {
      durationSec: 14,
    });
    const srtPath = mediaFixtures.generateSrtFile("t3-p8-agents.srt");
    const project = await createProject(api, {
      title: "T3-P8 Transcript x Agents",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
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

      expect(ready.candidates.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(ready.candidates[0]!.tags)).toBe(true);
      expect(ready.latestWorkflowRun?.tasks.length).toBeGreaterThanOrEqual(6);
      for (const task of ready.latestWorkflowRun?.tasks ?? []) {
        expect(Array.isArray(task.dependsOnTaskIds)).toBe(true);
      }

      await page.goto(`/projects/${project.id}`);
      await page.getByTestId("tab-assistant").click();
      const firstCard = page
        .locator('[data-testid^="suggestion-card-"]')
        .first();
      await expect(firstCard).toBeVisible({ timeout: 15_000 });
      const sugId = (await firstCard.getAttribute("data-testid"))!.replace(
        "suggestion-card-",
        ""
      );

      await page.getByTestId(`suggestion-preview-${sugId}`).click();
      await expect(page.getByTestId("suggestion-preview-banner")).toBeVisible();
      await page.getByTestId("toggle-before-after-btn").click();
      await expect(
        page.getByTestId("suggestion-preview-banner")
      ).toContainText(/Before/i);
      await page.getByTestId(`suggestion-apply-${sugId}`).click();
      await expect(
        page.getByTestId(`suggestion-applied-${sugId}`)
      ).toBeVisible();

      await page.getByTestId("tab-social").click();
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

      const firstTextarea = page
        .locator('[data-testid^="social-textarea-"]')
        .first();
      await expect(firstTextarea).toBeVisible({ timeout: 15_000 });
      const socialId = (await firstTextarea.getAttribute(
        "data-testid"
      ))!.replace("social-textarea-", "");
      const generatedText = await firstTextarea.inputValue();
      expect(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(generatedText)).toBe(
        false
      );

      const editedCopy = "Pair 8 verified social hook without emojis";
      await firstTextarea.fill(editedCopy);
      const patchWait = page.waitForResponse(
        (res) =>
          res.url().includes("/social-captions") &&
          res.request().method() === "PATCH"
      );
      await page.getByTestId(`save-social-edit-${socialId}`).click();
      expect((await patchWait).status()).toBe(200);

      await page.reload();
      await page.getByTestId("tab-social").click();
      await expect(
        page.locator('[data-testid^="social-textarea-"]').first()
      ).toHaveValue(editedCopy);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("T3-P9 (EF8 x EF9): agent plan detects streamer split layout, 60fps reference style, Source Regions, custom aspect & reframe without mutating timestamps @tier3 @ef8 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generateDetectorCompliantStreamerMp4(
      ffmpegPath,
      mediaFixtures.filePath("t3-p9-split.mp4")
    );
    const srtPath = mediaFixtures.generateSrtFile("t3-p9-split.srt");
    const project = await createProject(api, {
      title: "T3-P9 Agent Plan x Framing",
      editingInstructions:
        "Frame the webcam on top and moving gameplay on bottom for 9:16 Shorts.",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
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
      const cand = ready.candidates[0]!;
      const origStart = cand.startSec;
      const origEnd = cand.endSec;

      expect(cand.edit?.renderSettings.layoutMode).toBe("stream_split");
      expect(cand.edit?.renderSettings.referenceStyle).toBe(
        "viral_reaction_cut"
      );
      expect(cand.edit?.renderSettings.outputFps).toBe(60);
      expect(
        cand.edit?.renderSettings.streamLayout?.gameplayTrack?.length ?? 0
      ).toBeGreaterThanOrEqual(24);

      await page.goto(`/projects/${project.id}`);
      await expect(page.getByTestId("tracking-telemetry")).toBeVisible();
      await expect(page.getByTestId("stream-split-preview")).toBeVisible();

      await page.getByRole("button", { name: "Source Regions" }).click();
      await expect(page.getByTestId("source-webcam-overlay")).toBeVisible();
      await expect(page.getByTestId("source-gameplay-overlay")).toBeVisible();

      await page.getByTestId("aspect-ratio-btn-custom").click();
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

      const after = (await getProject(
        api,
        project.id
      )) as ExtendedProjectDetail;
      expect(after.candidates[0]?.startSec).toBe(origStart);
      expect(after.candidates[0]?.endSec).toBe(origEnd);
      expect(after.candidates[0]?.edit?.aspectRatio).toBe("custom");
      expect(after.candidates[0]?.edit?.renderSettings.customAspectWidth).toBe(
        720
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("T3-P10 (EF9 x EF10): caption BorderStyle (1 vs 3), custom watermark, splitRatio & 60fps render match ASS, ffprobe & RGB pixel regions @tier3 @ef9 @ef10", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    test.setTimeout(240_000);
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generateDetectorCompliantStreamerMp4(
      ffmpegPath,
      mediaFixtures.filePath("t3-p10-render.mp4")
    );
    const srtPath = mediaFixtures.generateSrtFile("t3-p10-render.srt");
    const project = await createProject(api, {
      title: "T3-P10 Framing x 60fps Render",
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
      await page.getByTestId("tab-captions").click();
      await expect(
        page.getByTestId("caption-presets-grid").locator("button")
      ).toHaveCount(7);
      await page.getByTestId("caption-preset-no_background").click();
      await expect(
        page.getByTestId("caption-background-toggle")
      ).toHaveAttribute("aria-checked", "false");
      await page.getByTestId("caption-studio-save-btn").click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.getByTestId("tab-properties").click();
      await page.getByRole("button", { name: /^Render 9:16$/ }).click();
      const renders1 = (await pollRendersPassed(api, project.id, {
        expectedCount: 1,
      })) as ExtendedRenderOutput[];
      const ass1Res = await api.get(
        `/api/files/${renders1[0]!.storageKey!.replace(/\.mp4$/i, ".ass")}`
      );
      expect(ass1Res.status()).toBe(200);
      expect(await ass1Res.text()).toMatch(
        /Style: Default,[^,]+,\d+,[^,]+,[^,]+,[^,]+,[^,]+,-?\d,0,0,0,100,100,0,0,1,/
      );

      await page.getByTestId("tab-captions").click();
      await page.getByTestId("caption-preset-clean_minimal").click();
      await expect(
        page.getByTestId("caption-background-toggle")
      ).toHaveAttribute("aria-checked", "true");
      await page.getByTestId("caption-studio-save-btn").click();
      await expect(page.getByText(/Clip edits saved|Saved \(/i)).toBeVisible();

      await page.getByTestId("tab-properties").click();
      await page
        .locator('input[aria-label="Custom watermark text"]')
        .fill("@Pair10Creator");
      await page
        .locator('input[aria-label="Webcam height split ratio"]')
        .fill("0.36");
      await page
        .locator('textarea[aria-label="Caption cue 1 text"]')
        .fill("PAIR 10 PIXEL VERIFIED");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/Clip edits saved/i)).toBeVisible();

      await page.getByRole("button", { name: /^Render 9:16$/ }).click();
      const renders2 = (await pollRendersPassed(api, project.id, {
        expectedCount: 2,
      })) as ExtendedRenderOutput[];
      const latestRender = renders2[0]!;
      const ass2Res = await api.get(
        `/api/files/${latestRender.storageKey!.replace(/\.mp4$/i, ".ass")}`
      );
      expect(ass2Res.status()).toBe(200);
      const ass2Text = await ass2Res.text();
      expect(ass2Text).toMatch(
        /Style: Default,[^,]+,\d+,[^,]+,[^,]+,[^,]+,[^,]+,-?\d,0,0,0,100,100,0,0,3,/
      );
      expect(ass2Text).toContain("@Pair10Creator");
      expect(ass2Text.toUpperCase()).toContain("PAIR 10 PIXEL VERIFIED");

      const dlRes = await api.get(latestRender.downloadUrl!);
      expect(dlRes.status()).toBe(200);
      const mp4File = mediaFixtures.filePath("t3-p10-out.mp4");
      fs.writeFileSync(mp4File, await dlRes.body());
      const probed = mediaFixtures.probeMedia(mp4File);
      expect(probed.width).toBe(1080);
      expect(probed.height).toBe(1920);
      expect(probed.hasVideo).toBe(true);
      expect(probed.hasAudio).toBe(true);
      expect(probed.fps).toBeGreaterThanOrEqual(55);

      const rgb = mediaFixtures.sampleScaledFrameRgb24(mp4File, 1.5, 270, 480);
      const stats = inspectStreamerVerticalFrame(rgb);
      expect(stats.webcamMeanLuma).toBeGreaterThan(20);
      expect(stats.webcamBluePx).toBeGreaterThan(200);
      expect(stats.webcamFacePx).toBeGreaterThan(60);
      expect(stats.gameplayMeanLuma).toBeGreaterThan(20);
      expect(stats.gameplayCharPx).toBeGreaterThan(80);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("T3-P11 (EF10 x EF11): batch-rendered MP4s support HTTP 206 Range streaming, 416 error, attachment download, UI rename, and delete cleanup @tier3 @ef10 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("t3-p11-batch.mp4", {
      durationSec: 20,
    });
    const srtPath = mediaFixtures.generateSrtFile("t3-p11-batch.srt");
    const project = await createProject(api, {
      title: "T3-P11 Batch Render x Export",
      desiredClipCount: 2,
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const targetCands = ready.candidates.slice(0, 2);
      expect(targetCands.length).toBeGreaterThanOrEqual(1);

      for (const cand of targetCands) {
        const appRes = await api.patch(
          `/api/projects/${project.id}/candidates/${cand.id}`,
          { data: { candidateStatus: "APPROVED" } }
        );
        expect(appRes.status()).toBe(200);
      }

      const batchRes = await api.post(
        `/api/projects/${project.id}/renders/batch`,
        { data: {} }
      );
      expect([200, 202]).toContain(batchRes.status());

      const renders = (await pollRendersPassed(api, project.id, {
        expectedCount: targetCands.length,
        timeoutMs: 150_000,
      })) as ExtendedRenderOutput[];
      const firstRender = renders[0]!;
      expect(firstRender.previewUrl).toBeTruthy();
      expect(firstRender.downloadUrl).toBeTruthy();

      const rangeRes = await api.get(firstRender.previewUrl!, {
        headers: { Range: "bytes=0-2047" },
      });
      expect(rangeRes.status()).toBe(206);
      expect(rangeRes.headers()["accept-ranges"]).toBe("bytes");
      expect(rangeRes.headers()["content-range"]).toMatch(/^bytes 0-2047\/\d+$/);

      const invalidRange = await api.get(firstRender.previewUrl!, {
        headers: { Range: "bytes=999999999-" },
      });
      expect(invalidRange.status()).toBe(416);

      const dlRes = await api.get(firstRender.downloadUrl!);
      expect(dlRes.status()).toBe(200);
      expect(dlRes.headers()["content-disposition"]).toContain("attachment");

      const renameRes = await api.patch(
        `/api/projects/${project.id}/renders/${firstRender.id}`,
        { data: { title: "Pair 11 Renamed Export" } }
      );
      expect(renameRes.status()).toBe(200);

      await page.goto(`/projects/${project.id}/renders`);
      await expect(page.getByText("Pair 11 Renamed Export")).toBeVisible();

      const delRes = await api.delete(
        `/api/projects/${project.id}/renders/${firstRender.id}`
      );
      expect(delRes.status()).toBe(200);
      if (firstRender.storageKey) {
        const goneRes = await api.get(`/api/files/${firstRender.storageKey}`);
        expect(goneRes.status()).toBe(404);
      }

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("T3-P12 (EF3 x EF10): cancelling active RENDER_CLIP aborts FFmpeg with zero orphans and retry completes to valid MP4 @tier3 @ef3 @ef10", async ({
    api,
    mediaFixtures,
  }) => {
    const baseline = await snapshotProcessIds();
    const mp4Path = mediaFixtures.generateStandardMp4("t3-p12-cancel.mp4", {
      durationSec: 30,
    });
    const srtPath = mediaFixtures.generateSrtFile("t3-p12-cancel.srt");
    const project = await createProject(api, {
      title: "T3-P12 Cancel & Retry Render",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      let cancelledJobId = "";
      let lastJobId = "";
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const renderRes = await api.post(
          `/api/projects/${project.id}/candidates/${candId}/render`,
          { data: attempt === 0 ? {} : { force: true } }
        );
        expect([200, 202]).toContain(renderRes.status());
        const renderBody = (await renderRes.json()) as {
          job: ProcessingJobDto;
        };
        lastJobId = renderBody.job.id;

        const cancelRes = await api.post(`/api/jobs/${lastJobId}/cancel`);
        expect([200, 409]).toContain(cancelRes.status());
        if (cancelRes.status() === 200) {
          const cancelled = (await cancelRes.json()) as {
            job: ProcessingJobDto;
          };
          expect(cancelled.job.status).toBe("CANCELLED");
          cancelledJobId = lastJobId;
          break;
        }
      }

      await assertNoOrphanProcesses(baseline);

      if (cancelledJobId) {
        const retried = await retryJob(api, cancelledJobId);
        expect(retried.status).toBe("QUEUED");
        const terminal = await pollUntilJobTerminal(
          api,
          project.id,
          cancelledJobId,
          { timeoutMs: 120_000 }
        );
        expect(terminal.status).toBe("SUCCEEDED");
      } else {
        const terminal = await pollUntilJobTerminal(api, project.id, lastJobId, {
          timeoutMs: 120_000,
        });
        expect(terminal.status).toBe("SUCCEEDED");
      }

      const renders = await pollRendersPassed(api, project.id, {
        expectedCount: 1,
      });
      const dlRes = await api.get(renders[0]!.downloadUrl!);
      expect(dlRes.status()).toBe(200);
      const outMp4 = mediaFixtures.filePath("t3-p12-retried.mp4");
      fs.writeFileSync(outMp4, await dlRes.body());
      const probed = mediaFixtures.probeMedia(outMp4);
      expect(probed.hasVideo).toBe(true);
      expect(probed.hasAudio).toBe(true);

      await assertNoOrphanProcesses(baseline);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("T3-P13 (EF6 x EF11): zero-copy local MP4 import renders downloadable Range-capable MP4 without duplicating or deleting external source @tier3 @ef6 @ef11", async ({
    playwright,
    mediaFixtures,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const externalMp4 = mediaFixtures.generateStandardMp4(
          "t3-p13-source.mp4",
          { durationSec: 14 }
        );
        const externalSrt = mediaFixtures.generateSrtFile("t3-p13-source.srt");
        const sourceSize = fs.statSync(externalMp4).size;
        const storageBefore = new Set(
          collectFiles(path.join(server.dataDir, "storage")).map((f) => f.path)
        );

        const project = await createProject(api, {
          title: "T3-P13 Zero-Copy x Download",
        });
        await importLocalPath(api, project.id, {
          filePath: externalMp4,
          subtitlePath: externalSrt,
          copyToLibrary: false,
          ownershipConfirmed: true,
        });

        const ready = await pollAgentsReady(api, project.id);
        await api.post(
          `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
          { data: {} }
        );
        const renders = (await pollRendersPassed(api, project.id, {
          expectedCount: 1,
        })) as ExtendedRenderOutput[];

        // Ensure raw source MP4 was never duplicated into storage/
        const newStorage = collectFiles(
          path.join(server.dataDir, "storage")
        ).filter((f) => !storageBefore.has(f.path));
        const copiedSources = newStorage.filter(
          (f) =>
            f.path.includes("source") ||
            (f.size === sourceSize && !f.path.includes("renders"))
        );
        expect(copiedSources).toEqual([]);

        const rangeRes = await api.get(renders[0]!.previewUrl!, {
          headers: { Range: "bytes=0-4095" },
        });
        expect(rangeRes.status()).toBe(206);
        expect(rangeRes.headers()["accept-ranges"]).toBe("bytes");

        const dlRes = await api.get(renders[0]!.downloadUrl!);
        expect(dlRes.status()).toBe(200);
        expect(dlRes.headers()["content-disposition"]).toContain("attachment");
        const outMp4 = mediaFixtures.filePath("t3-p13-export.mp4");
        fs.writeFileSync(outMp4, await dlRes.body());
        const probed = mediaFixtures.probeMedia(outMp4);
        expect(probed.videoCodec).toBe("h264");
        expect(probed.audioCodec).toBe("aac");

        await deleteProject(api, project.id);
        expect(fs.existsSync(externalMp4)).toBe(true);
        expect(fs.statSync(externalMp4).size).toBe(sourceSize);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("T3-P14 (EF4 x EF12): CLIPFORGE_DESKTOP_TOKEN loopback guard + DPAPI safeStorage bridge + strict browser renderer isolation @tier3 @ef4 @ef12", async ({
    playwright,
    browser,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const bridge = await startMockSafeStorageBridge(token);

    try {
      const server = await bootIsolatedServer({
        desktopToken: token,
        env: { CLIPFORGE_SAFE_STORAGE_URL: bridge.url },
      });

      try {
        const unauthedApi = await playwright.request.newContext({
          baseURL: server.baseUrl,
        });
        const authedApi = await playwright.request.newContext({
          baseURL: server.baseUrl,
          extraHTTPHeaders: buildTokenHeaders(token),
        });

        try {
          expect((await unauthedApi.get("/api/projects")).status()).toBe(401);
          expect((await unauthedApi.get("/api/settings")).status()).toBe(401);
          const healthRes = await unauthedApi.get("/api/health");
          expect(healthRes.status()).toBe(200);
          expect(await healthRes.text()).not.toContain(token);

          const secretVal = "AIzaSyPair14DpapiBridge001";
          const patched = await patchSettings(
            authedApi,
            { geminiApiKey: secretVal },
            { desktopToken: token }
          );
          expect(patched.status).toBe(200);

          const settingsDisk = fs.readFileSync(
            path.join(server.dataDir, "config", "settings.json"),
            "utf8"
          );
          expect(settingsDisk).toContain("dpapi-v1:");
          expect(settingsDisk).not.toContain(secretVal);

          const fetched = await getSettings(authedApi, { desktopToken: token });
          expect(fetched.hasGeminiApiKey).toBe(true);

          const trustedContext = await browser.newContext({
            baseURL: server.baseUrl,
            extraHTTPHeaders: buildTokenHeaders(token),
          });
          const trustedPage = await trustedContext.newPage();
          const { consoleErrors, pageErrors } =
            attachErrorListeners(trustedPage);
          try {
            for (const route of ["/", "/settings", "/projects/new"]) {
              const nav = await trustedPage.goto(route);
              expect(nav?.status()).toBe(200);
              const isolation = await trustedPage.evaluate(() => {
                const w = window as unknown as Record<string, unknown>;
                return {
                  hasDesktop: typeof w.clipforgeDesktop !== "undefined",
                  hasRequire: typeof w.require !== "undefined",
                  hasProcess: typeof w.process !== "undefined",
                };
              });
              expect(isolation).toEqual({
                hasDesktop: false,
                hasRequire: false,
                hasProcess: false,
              });
            }
            expect(consoleErrors).toEqual([]);
            expect(pageErrors).toEqual([]);
          } finally {
            await trustedContext.close();
          }
        } finally {
          await unauthedApi.dispose();
          await authedApi.dispose();
        }
      } finally {
        await server.stop();
      }
    } finally {
      await bridge.close();
    }
  });

  test("T3-P15 (EF11 x EF12): window.clipforgeDesktop export bridge IPC + web fallback on /renders + packaged PE binary check when present @tier3 @ef11 @ef12", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("t3-p15-desktop.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("t3-p15-desktop.srt");
    const project = await createProject(api, {
      title: "T3-P15 Export x Electron Bridge",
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

      // Web fallback check (no window.clipforgeDesktop)
      await page.goto(`/projects/${project.id}/renders`);
      const downloadLink = page
        .getByRole("link", { name: "Download MP4" })
        .first();
      await expect(downloadLink).toBeVisible();
      expect(await downloadLink.getAttribute("href")).toContain("/api/files/");

      // Desktop preload IPC contract check
      await page.addInitScript(() => {
        const calls: string[] = [];
        (window as unknown as Record<string, unknown>).__p15IpcCalls = calls;
        (window as unknown as Record<string, unknown>).clipforgeDesktop = {
          isDesktop: true,
          openVideoDialog: async () => ({ canceled: true }),
          openSubtitleDialog: async () => ({ canceled: true }),
          getPathForDroppedFile: () => null,
          saveFileDialog: async () => {
            calls.push("saveFileDialog");
            return {
              canceled: false,
              filePath: "C:\\Users\\Creator\\Videos\\ClipForge\\clip.mp4",
            };
          },
          chooseFolderDialog: async () => {
            calls.push("chooseFolderDialog");
            return {
              canceled: false,
              folderPath: "C:\\Users\\Creator\\Videos\\ClipForge",
            };
          },
          downloadToFile: async () => {
            calls.push("downloadToFile");
            return { ok: true, bytesWritten: 4096 };
          },
          exportFilesToFolder: async () => {
            calls.push("exportFilesToFolder");
            return { exported: 1, failed: [] };
          },
          revealInExplorer: async () => {
            calls.push("revealInExplorer");
            return true;
          },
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

      await page.reload();
      await page.getByRole("button", { name: /Save As/i }).first().click();
      await page.getByRole("button", { name: /Export All/i }).first().click();

      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as unknown as { __p15IpcCalls?: string[] })
                .__p15IpcCalls ?? []
          )
        )
        .toEqual(
          expect.arrayContaining([
            "saveFileDialog",
            "downloadToFile",
            "chooseFolderDialog",
            "exportFilesToFolder",
          ])
        );

      const packagedExe = findPackagedExePath();
      if (packagedExe) {
        const header = Buffer.alloc(2);
        const fd = fs.openSync(packagedExe, "r");
        try {
          fs.readSync(fd, header, 0, 2, 0);
        } finally {
          fs.closeSync(fd);
        }
        expect(header.toString("ascii")).toBe("MZ");
      }

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });
});
