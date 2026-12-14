import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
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
} from "./helpers/api-client";
import { bootIsolatedServer, expect, test } from "./helpers/clipforge-fixture";
import {
  assertNoOrphanProcesses,
  snapshotProcessIds,
} from "./helpers/process-audit";
import { killProcessTree } from "./helpers/server-harness";

interface ExtendedClipEdit {
  aspectRatio?: string;
  captionTheme?: string;
  showCaptionBackground?: boolean | null;
  renderSettings: {
    referenceStyle?: string;
    layoutMode?: string;
    captionBurstMode?: boolean;
    punchZoomEnabled?: boolean;
    outputFps?: number;
    watermarkText?: string | null;
    streamLayout?: {
      webcamSide?: string;
      webcamRect: { x: number; y: number; width: number; height: number };
      gameplayTrack?: Array<{ tSec: number; x: number }>;
    } | null;
  };
}

interface ExtendedClipCandidate extends ClipCandidateDto {
  edit?: ExtendedClipEdit | null;
}

interface ExtendedRenderOutput extends RenderOutputDto {
  storageKey?: string | null;
  qcStatus?: string | null;
  width?: number | null;
  height?: number | null;
}

interface ExtendedAgentWorkflowRun extends AgentWorkflowRunDto {
  tasks: AgentTaskDto[];
}

interface ExtendedProjectDetail extends ProjectDetailResponse {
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

async function setSettingControlValue(
  page: Page,
  opts: {
    attrSelector: string;
    labelPattern: RegExp;
    value: string;
  }
): Promise<void> {
  const control = page
    .locator(opts.attrSelector)
    .or(page.getByLabel(opts.labelPattern))
    .first();
  await expect(control).toBeVisible();
  const tag = await control.evaluate((el) => el.tagName.toLowerCase());
  const type = await control.getAttribute("type");
  if (tag === "select") {
    await control.selectOption(opts.value);
    return;
  }
  if (tag === "input" && type === "radio") {
    const radioName = await control.getAttribute("name");
    const targetRadio = radioName
      ? page
          .locator(
            `input[type="radio"][name="${radioName}"][value="${opts.value}"]`
          )
          .first()
      : page.locator(`input[type="radio"][value="${opts.value}"]`).first();
    await targetRadio.check();
    return;
  }
  await control.fill(opts.value);
}

async function expectSettingControlValue(
  page: Page,
  opts: {
    attrSelector: string;
    labelPattern: RegExp;
    expectedValue: string;
  }
): Promise<void> {
  const control = page
    .locator(opts.attrSelector)
    .or(page.getByLabel(opts.labelPattern))
    .first();
  await expect(control).toBeAttached();
  const tag = await control.evaluate((el) => el.tagName.toLowerCase());
  const type = await control.getAttribute("type");
  if (tag === "input" && type === "radio") {
    const radioName = await control.getAttribute("name");
    const targetRadio = radioName
      ? page
          .locator(
            `input[type="radio"][name="${radioName}"][value="${opts.expectedValue}"]`
          )
          .first()
      : page
          .locator(`input[type="radio"][value="${opts.expectedValue}"]`)
          .first();
    await expect(targetRadio).toBeChecked();
    return;
  }
  await expect(control).toHaveValue(opts.expectedValue);
}

function inspectStreamerSplitFrameRgb(rgb: Buffer) {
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

test.describe("Tier 4 Real-World Creator Scenarios (Scenarios 1–6) @tier4", () => {
  test("Scenario 1: Zero-Setup First-Launch Creator Studio (fresh dataDir -> auto-auth -> upload MP4+SRT -> agents -> approve -> 9:16 render -> ffprobe) @tier4 @ef1 @ef2 @ef3 @ef4 @ef6 @ef7 @ef8 @ef10 @ef11", async ({
    playwright,
    browser,
    mediaFixtures,
  }) => {
    test.setTimeout(240_000);
    const baselinePids = await snapshotProcessIds();
    const server = await bootIsolatedServer();
    let createdProjectId: string | null = null;

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      const context = await browser.newContext({ baseURL: server.baseUrl });
      const page = await context.newPage();
      const { consoleErrors, pageErrors } = attachErrorListeners(page);

      try {
        const health = await waitForHealth(api);
        expect(health.status).toBe("ok");
        expect(health.db).toBe("connected");
        expect(health.queue).toBe("sqlite");
        expect(health.workerAlive).toBe(true);
        expect(health.storageDriver).toBe("local");

        for (const rel of [
          "db",
          "storage",
          path.join("models", "whisper"),
          "config",
          "logs",
        ]) {
          expect(fs.existsSync(path.join(server.dataDir, rel))).toBe(true);
        }
        expect(
          fs.existsSync(path.join(server.dataDir, "db", "clipforge.db"))
        ).toBe(true);
        const secrets = readSecretsValues(path.join(server.dataDir, "config"));
        expect(secrets.length).toBeGreaterThanOrEqual(2);
        for (const sec of secrets) {
          expect(sec.length).toBeGreaterThanOrEqual(32);
        }

        // First-launch browser visit: auto-authenticated without /login or Sign out
        await page.goto("/");
        await expect(page).toHaveURL(/\/$/);
        await expect(
          page.getByRole("heading", { name: "ClipForge Studio" })
        ).toBeVisible();
        await expect(
          page.locator('button[aria-label="Sign out"]')
        ).toHaveCount(0);
        await expect(page.getByText(/Worker ready/i).first()).toBeVisible();

        const mp4Path = mediaFixtures.generateStandardMp4("scenario1.mp4", {
          durationSec: 14,
          width: 1280,
          height: 720,
          fps: 30,
        });
        const srtPath = mediaFixtures.generateSrtFile("scenario1.srt");

        await page.getByRole("link", { name: "New Project" }).first().click();
        await expect(page).toHaveURL(/\/projects\/new$/);

        await page.fill("#proj-title", "Scenario 1 Creator Launch");
        await page.fill(
          "#proj-instructions",
          "Extract the strongest vertical retention hook with bold captions."
        );
        await page
          .locator('input[type="file"][accept*=".mp4"]')
          .setInputFiles(mp4Path);
        await page
          .locator('input[type="file"][accept=".srt,.vtt"]')
          .setInputFiles(srtPath);
        await page.getByLabel(/I own this video/i).check();

        await page.getByRole("button", { name: "Generate Clips" }).click();
        await page.waitForURL(/\/projects\/(?!new)[^/]+$/, {
          timeout: 30_000,
        });
        createdProjectId = page.url().split("/").pop() ?? null;
        expect(createdProjectId).toBeTruthy();

        const ready = (await pollAgentsReady(
          api,
          createdProjectId!
        )) as ExtendedProjectDetail;
        expect(ready.candidates.length).toBeGreaterThanOrEqual(1);
        for (const task of ready.latestWorkflowRun?.tasks ?? []) {
          expect(Array.isArray(task.dependsOnTaskIds)).toBe(true);
        }

        await page.getByTestId("tab-transcript").click();
        await expect(
          page.getByText(/Stop spending four hours/i).first()
        ).toBeVisible();

        await page.getByTestId("tab-agents").click();
        await expect(page.getByText("Ready for review").first()).toBeVisible({
          timeout: 30_000,
        });

        await page.getByTestId("tab-properties").click();
        await page.getByRole("button", { name: /^Approve$/ }).last().click();
        await expect(
          page.getByRole("button", { name: /^Approved$/ }).last()
        ).toBeVisible({ timeout: 10_000 });

        await page.getByRole("button", { name: /^Render 9:16$/ }).click();
        await expect(
          page.getByText(/FFmpeg render queued|Matching render/i)
        ).toBeVisible({ timeout: 15_000 });

        await page.getByRole("link", { name: /Exports \(/i }).click();
        await expect(page).toHaveURL(
          new RegExp(`/projects/${createdProjectId}/renders$`)
        );
        await expect(page.getByText("QC PASSED").first()).toBeVisible({
          timeout: 120_000,
        });
        await expect(page.getByText("1080×1920").first()).toBeVisible();

        const downloadPromise = page.waitForEvent("download");
        await page.getByRole("link", { name: "Download MP4" }).first().click();
        const download = await downloadPromise;
        const savedMp4 = mediaFixtures.filePath("scenario1-export.mp4");
        await download.saveAs(savedMp4);

        const probed = mediaFixtures.probeMedia(savedMp4);
        expect(probed.videoCodec).toBe("h264");
        expect(probed.audioCodec).toBe("aac");
        expect(probed.width).toBe(1080);
        expect(probed.height).toBe(1920);
        expect(probed.durationSec).toBeGreaterThan(1);

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        if (createdProjectId) {
          await deleteProject(api, createdProjectId);
        }
        await context.close();
        await api.dispose();
      }
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baselinePids);
    }
  });

  test("Scenario 2: Streamer Split-Layout, Caption Presets, Watermark, 60fps Render & Raw RGB Pixel Audit @tier4 @ef6 @ef7 @ef8 @ef9 @ef10", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    test.setTimeout(240_000);
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generateDetectorCompliantStreamerMp4(
      ffmpegPath,
      mediaFixtures.filePath("scenario2-stream.mp4")
    );
    const srtPath = mediaFixtures.generateSrtFile("scenario2-stream.srt", [
      {
        start: "00:00:00,500",
        end: "00:00:05,000",
        text: "Opening gaming reaction as the boss spawns on the left lane.",
      },
      {
        start: "00:00:07,000",
        end: "00:00:12,500",
        text: "Watch the character sprint across the center bridge mid-fight.",
      },
      {
        start: "00:00:12,500",
        end: "00:00:17,500",
        text: "Final clutch finish on the far right side of the arena.",
      },
    ]);

    let createdProjectId: string | null = null;
    try {
      await page.goto("/projects/new");
      await page.fill("#proj-title", "Scenario 2 Streamer Split Audit");
      await page.fill(
        "#proj-instructions",
        "Frame the streamer webcam on top and moving gameplay below at 60fps."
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
      await page.getByLabel(/I own this video/i).check();
      await page.getByRole("button", { name: "Generate Clips" }).click();

      await page.waitForURL(/\/projects\/(?!new)[^/]+$/, { timeout: 30_000 });
      createdProjectId = page.url().split("/").pop() ?? null;
      expect(createdProjectId).toBeTruthy();

      const ready = (await pollAgentsReady(
        api,
        createdProjectId!
      )) as ExtendedProjectDetail;
      const cand = ready.candidates[0]!;
      expect(cand.edit?.renderSettings.layoutMode).toBe("stream_split");
      expect(cand.edit?.renderSettings.outputFps).toBe(60);
      expect(
        cand.edit?.renderSettings.streamLayout?.gameplayTrack?.length ?? 0
      ).toBeGreaterThanOrEqual(24);

      await expect(page.getByText("Ready for review").first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("placeholder-captions-warning")).toBeHidden();
      await expect(page.getByTestId("stream-split-preview")).toBeVisible();
      await expect(page.getByTestId("tracking-telemetry")).toBeVisible();

      // Caption preset BorderStyle=1 (no_background) render check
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
      const renders1 = (await pollRendersPassed(api, createdProjectId!, {
        expectedCount: 1,
      })) as ExtendedRenderOutput[];
      const ass1Res = await api.get(
        `/api/files/${renders1[0]!.storageKey!.replace(/\.mp4$/i, ".ass")}`
      );
      expect(ass1Res.status()).toBe(200);
      expect(await ass1Res.text()).toMatch(
        /Style: Default,[^,]+,\d+,[^,]+,[^,]+,[^,]+,[^,]+,-?\d,0,0,0,100,100,0,0,1,/
      );

      // Switch to clean_minimal (BorderStyle=3), custom watermark, split ratio & cue edit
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
        .fill("@StreamerPro");
      await expect(page.getByTestId("preview-watermark")).toContainText(
        "@StreamerPro"
      );
      await page
        .locator('input[aria-label="Webcam height split ratio"]')
        .fill("0.36");
      await page
        .locator('textarea[aria-label="Caption cue 1 text"]')
        .fill("STREAMER PIXEL AUDIT");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/Clip edits saved/i)).toBeVisible();

      await page.reload();
      await page.getByTestId("tab-properties").click();
      await expect(
        page.locator('input[aria-label="Custom watermark text"]')
      ).toHaveValue("@StreamerPro");
      await expect(
        page.locator('input[aria-label="Webcam height split ratio"]')
      ).toHaveValue("0.36");
      await expect(
        page.locator('textarea[aria-label="Caption cue 1 text"]')
      ).toHaveValue("STREAMER PIXEL AUDIT");

      await page.getByRole("button", { name: /^Render 9:16$/ }).click();
      const renders2 = (await pollRendersPassed(api, createdProjectId!, {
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
      expect(ass2Text).toContain("@StreamerPro");
      expect(ass2Text.toUpperCase()).toContain("STREAMER PIXEL AUDIT");

      await page.goto(`/projects/${createdProjectId}/renders`);
      await expect(page.getByText("QC PASSED").first()).toBeVisible();
      const dlPromise = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download MP4" }).first().click();
      const dl = await dlPromise;
      const savedMp4 = mediaFixtures.filePath("scenario2-final.mp4");
      await dl.saveAs(savedMp4);

      const probed = mediaFixtures.probeMedia(savedMp4);
      expect(probed.width).toBe(1080);
      expect(probed.height).toBe(1920);
      expect(probed.hasVideo).toBe(true);
      expect(probed.hasAudio).toBe(true);
      expect(probed.fps).toBeGreaterThanOrEqual(55);
      expect(probed.durationSec).toBeGreaterThanOrEqual(8);

      // Raw RGB pixel audit on generateStreamerSplitMp4 (no gameplayYellowPx)
      const sampleTimes = [
        Math.min(2.0, probed.durationSec * 0.15),
        probed.durationSec * 0.5,
        Math.max(probed.durationSec * 0.5 + 1.0, probed.durationSec - 2.0),
      ];
      for (const ts of sampleTimes) {
        const rgb = mediaFixtures.sampleScaledFrameRgb24(savedMp4, ts, 270, 480);
        const stats = inspectStreamerSplitFrameRgb(rgb);
        expect(stats.webcamMeanLuma).toBeGreaterThan(20);
        expect(stats.webcamBluePx).toBeGreaterThan(200);
        expect(stats.webcamFacePx).toBeGreaterThan(60);
        expect(stats.gameplayMeanLuma).toBeGreaterThan(20);
        expect(stats.gameplayCharPx).toBeGreaterThan(80);
      }

      const activeCueRel = [
        2.0 - cand.startSec,
        9.0 - cand.startSec,
        14.0 - cand.startSec,
      ].find((t) => t >= 0.4 && t <= probed.durationSec - 0.4);
      const silentGapRel = 6.0 - cand.startSec;
      if (
        activeCueRel !== undefined &&
        silentGapRel >= 0.4 &&
        silentGapRel <= probed.durationSec - 0.4
      ) {
        const cueStats = inspectStreamerSplitFrameRgb(
          mediaFixtures.sampleScaledFrameRgb24(savedMp4, activeCueRel, 270, 480)
        );
        const gapStats = inspectStreamerSplitFrameRgb(
          mediaFixtures.sampleScaledFrameRgb24(savedMp4, silentGapRel, 270, 480)
        );
        expect(cueStats.captionBrightPx).toBeGreaterThan(
          gapStats.captionBrightPx
        );
      }

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (createdProjectId) {
        await deleteProject(api, createdProjectId);
      }
    }
  });

  test("Scenario 3: Settings Reconfiguration & Persistence Across Server Restart @tier4 @ef1 @ef2 @ef5 @ef10", async ({
    playwright,
    browser,
    mediaFixtures,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-scenario3-data-")
    );
    const customExportDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-scenario3-export-")
    );
    const geminiSecret = "AIzaSyScenario3Key12345";

    try {
      const server1 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api1 = await playwright.request.newContext({
          baseURL: server1.baseUrl,
        });
        const ctx1 = await browser.newContext({ baseURL: server1.baseUrl });
        const page1 = await ctx1.newPage();
        const { consoleErrors, pageErrors } = attachErrorListeners(page1);

        try {
          await page1.goto("/");
          await page1
            .locator("header")
            .getByRole("link", { name: /Settings/i })
            .first()
            .click();
          await expect(page1).toHaveURL(/\/settings$/);

          await setSettingControlValue(page1, {
            attrSelector:
              'select[name*="transcript" i], select[id*="transcript" i], input[name*="transcript" i]',
            labelPattern: /Transcription Provider|Transcript Provider/i,
            value: "dev",
          });
          await setSettingControlValue(page1, {
            attrSelector:
              'select[name*="agent" i], select[id*="agent" i], input[name*="agent" i]',
            labelPattern: /Agent Provider|AI Editing Agent/i,
            value: "deterministic",
          });
          await setSettingControlValue(page1, {
            attrSelector: 'select[name*="encoder" i], select[id*="encoder" i]',
            labelPattern: /Video Encoder|Encoder/i,
            value: "libx264",
          });
          await setSettingControlValue(page1, {
            attrSelector: 'input[name*="export" i], input[id*="export" i]',
            labelPattern: /Default Export|Export Directory|Export Folder/i,
            value: customExportDir,
          });

          const geminiInput = page1
            .locator('input[name*="gemini" i], input[id*="gemini" i]')
            .or(page1.getByLabel(/Gemini API Key/i))
            .first();
          if (await geminiInput.isVisible().catch(() => false)) {
            await geminiInput.fill(geminiSecret);
          }

          await page1
            .getByRole("button", { name: /Save Settings|Save/i })
            .first()
            .click();
          await expect(
            page1.getByText(/Settings saved|Saved/i).first()
          ).toBeVisible();

          const s1 = await getSettings(api1);
          expect(s1.transcriptProvider).toBe("dev");
          expect(s1.agentProvider).toBe("deterministic");
          expect(s1.videoEncoder).toBe("libx264");
          expect(s1.defaultExportDir).toBe(customExportDir);

          // Ensure key is encrypted at rest and never exposed in API/HTML/logs
          if (!s1.hasGeminiApiKey) {
            await api1.patch("/api/settings", {
              data: { geminiApiKey: geminiSecret },
            });
          }
          const rawApiText = await (await api1.get("/api/settings")).text();
          expect(rawApiText).not.toContain(geminiSecret);
          expect(await page1.content()).not.toContain(geminiSecret);

          const settingsFile = path.join(
            sharedDataDir,
            "config",
            "settings.json"
          );
          expect(fs.existsSync(settingsFile)).toBe(true);
          expect(fs.readFileSync(settingsFile, "utf8")).not.toContain(
            geminiSecret
          );
          const logFile = path.join(sharedDataDir, "logs", "clipforge.log");
          if (fs.existsSync(logFile)) {
            expect(fs.readFileSync(logFile, "utf8")).not.toContain(
              geminiSecret
            );
          }

          expect(consoleErrors).toEqual([]);
          expect(pageErrors).toEqual([]);
        } finally {
          await ctx1.close();
          await api1.dispose();
        }
      } finally {
        await server1.stop();
      }

      // Restart server on the exact same CLIPFORGE_DATA_DIR
      const server2 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api2 = await playwright.request.newContext({
          baseURL: server2.baseUrl,
        });
        const ctx2 = await browser.newContext({ baseURL: server2.baseUrl });
        const page2 = await ctx2.newPage();
        const { consoleErrors, pageErrors } = attachErrorListeners(page2);

        try {
          const s2 = await getSettings(api2);
          expect(s2.transcriptProvider).toBe("dev");
          expect(s2.agentProvider).toBe("deterministic");
          expect(s2.videoEncoder).toBe("libx264");
          expect(s2.defaultExportDir).toBe(customExportDir);
          expect(s2.hasGeminiApiKey).toBe(true);

          await page2.goto("/settings");
          await expectSettingControlValue(page2, {
            attrSelector: 'select[name*="encoder" i], select[id*="encoder" i]',
            labelPattern: /Video Encoder|Encoder/i,
            expectedValue: "libx264",
          });
          await expectSettingControlValue(page2, {
            attrSelector: 'input[name*="export" i], input[id*="export" i]',
            labelPattern: /Default Export|Export Directory|Export Folder/i,
            expectedValue: customExportDir,
          });

          const project = await createProject(api2, {
            title: "Scenario 3 Post-Restart Render",
          });
          try {
            const mp4 = mediaFixtures.generateStandardMp4("s3-render.mp4", {
              durationSec: 10,
            });
            const srt = mediaFixtures.generateSrtFile("s3-render.srt");
            await uploadLocalMedia(api2, project.id, {
              videoPath: mp4,
              subtitlePath: srt,
              ownershipConfirmed: true,
            });
            const ready = await pollAgentsReady(api2, project.id);
            await api2.post(
              `/api/projects/${project.id}/candidates/${ready.candidates[0]!.id}/render`,
              { data: {} }
            );
            const renders = await pollRendersPassed(api2, project.id, {
              expectedCount: 1,
            });
            const dlRes = await api2.get(renders[0]!.downloadUrl!);
            expect(dlRes.status()).toBe(200);
            const outMp4 = mediaFixtures.filePath("s3-out.mp4");
            fs.writeFileSync(outMp4, await dlRes.body());
            const probed = mediaFixtures.probeMedia(outMp4);
            expect(probed.videoCodec).toBe("h264");
            expect(probed.audioCodec).toBe("aac");
          } finally {
            await deleteProject(api2, project.id);
          }

          expect(consoleErrors).toEqual([]);
          expect(pageErrors).toEqual([]);
        } finally {
          await ctx2.close();
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      removeDirSafe(sharedDataDir);
      removeDirSafe(customExportDir);
    }
  });

  test("Scenario 4: Zero-Copy Multi-File Local Import, Batch Framing & Batch Export Workflow @tier4 @ef6 @ef8 @ef9 @ef10 @ef11", async ({
    playwright,
    browser,
    mediaFixtures,
  }) => {
    test.setTimeout(240_000);
    const server = await bootIsolatedServer();

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      const ctx = await browser.newContext({ baseURL: server.baseUrl });
      const page = await ctx.newPage();
      const { consoleErrors, pageErrors } = attachErrorListeners(page);

      const externalMp4A = mediaFixtures.generateStandardMp4(
        "zero-copy-a.mp4",
        { durationSec: 24, width: 1280, height: 720, fps: 30 }
      );
      const externalSrtA = mediaFixtures.generateSrtFile("zero-copy-a.srt");
      const externalMp4B = mediaFixtures.generateStandardMp4(
        "zero-copy-b.mp4",
        { durationSec: 12, width: 1280, height: 720, fps: 30 }
      );
      const externalSrtB = mediaFixtures.generateSrtFile("zero-copy-b.srt");
      const sizeA = fs.statSync(externalMp4A).size;
      const sizeB = fs.statSync(externalMp4B).size;

      let projectAId = "";
      let projectBId = "";

      try {
        const storageBefore = new Set(
          collectFiles(path.join(server.dataDir, "storage")).map((f) => f.path)
        );

        const projA = await createProject(api, {
          title: "Scenario 4 Zero-Copy Batch A",
          desiredClipCount: 3,
          outputAspectRatio: "9:16",
        });
        projectAId = projA.id;
        const projB = await createProject(api, {
          title: "Scenario 4 Zero-Copy Multi B",
          desiredClipCount: 1,
        });
        projectBId = projB.id;

        const impA = await importLocalPath(api, projectAId, {
          filePath: externalMp4A,
          subtitlePath: externalSrtA,
          copyToLibrary: false,
          ownershipConfirmed: true,
        });
        expect([200, 201, 202]).toContain(impA.status);

        const impB = await importLocalPath(api, projectBId, {
          filePath: externalMp4B,
          subtitlePath: externalSrtB,
          copyToLibrary: false,
          ownershipConfirmed: true,
        });
        expect([200, 201, 202]).toContain(impB.status);

        const readyA = (await pollAgentsReady(
          api,
          projectAId
        )) as ExtendedProjectDetail;
        await pollAgentsReady(api, projectBId);
        expect(readyA.candidates.length).toBeGreaterThanOrEqual(2);

        // Verify zero source MP4 duplication inside dataDir/storage
        const newStorage = collectFiles(
          path.join(server.dataDir, "storage")
        ).filter((f) => !storageBefore.has(f.path));
        const copiedMp4s = newStorage.filter(
          (f) =>
            /\.(mp4|mov|mkv|webm)$/i.test(f.path) &&
            (f.size >= sizeA * 0.95 || f.size >= sizeB * 0.95)
        );
        expect(copiedMp4s).toEqual([]);

        const candidateIds = readyA.candidates.slice(0, 2).map((c) => c.id);
        const batchFrameRes = await api.post(
          `/api/projects/${projectAId}/candidates/batch-framing`,
          {
            data: {
              candidateIds,
              aspectRatio: "4:5",
              showCaptionBackground: false,
            },
          }
        );
        expect(batchFrameRes.status()).toBe(200);

        for (const cid of candidateIds) {
          const appRes = await api.patch(
            `/api/projects/${projectAId}/candidates/${cid}`,
            { data: { candidateStatus: "APPROVED" } }
          );
          expect(appRes.status()).toBe(200);
        }

        await page.goto(`/projects/${projectAId}`);
        await expect(page.getByTestId("stream-split-preview")).toHaveAttribute(
          "data-aspect-ratio",
          "4:5"
        );

        const renderApprovedBtn = page
          .getByRole("button", { name: /Render Approved \(/i })
          .first();
        await expect(renderApprovedBtn).toBeVisible();
        const batchRespWait = page.waitForResponse(
          (res) =>
            res.url().includes(`/api/projects/${projectAId}/renders/batch`) &&
            res.request().method() === "POST"
        );
        await renderApprovedBtn.click();
        expect([200, 202]).toContain((await batchRespWait).status());

        const renders = (await pollRendersPassed(api, projectAId, {
          expectedCount: 2,
          timeoutMs: 150_000,
        })) as ExtendedRenderOutput[];

        await page.goto(`/projects/${projectAId}/renders`);
        await expect(page.getByText("QC PASSED").first()).toBeVisible();
        await expect(page.getByText("1080×1350").first()).toBeVisible();

        for (let i = 0; i < 2; i += 1) {
          const r = renders[i]!;
          expect(r.previewUrl).toBeTruthy();
          expect(r.downloadUrl).toBeTruthy();

          const rangeRes = await api.get(r.previewUrl!, {
            headers: { Range: "bytes=0-2047" },
          });
          expect(rangeRes.status()).toBe(206);
          expect(rangeRes.headers()["accept-ranges"]).toBe("bytes");

          const dlRes = await api.get(r.downloadUrl!);
          expect(dlRes.status()).toBe(200);
          expect(dlRes.headers()["content-disposition"]).toContain("attachment");
          const outFile = mediaFixtures.filePath(`s4-export-${i}.mp4`);
          fs.writeFileSync(outFile, await dlRes.body());
          const probed = mediaFixtures.probeMedia(outFile);
          expect(probed.width).toBe(1080);
          expect(probed.height).toBe(1350);
          expect(probed.videoCodec).toBe("h264");
          expect(probed.audioCodec).toBe("aac");
        }

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        if (projectAId) await deleteProject(api, projectAId);
        if (projectBId) await deleteProject(api, projectBId);
        await ctx.close();
        await api.dispose();
      }

      // External local files must remain intact on disk after project deletion
      expect(fs.existsSync(externalMp4A)).toBe(true);
      expect(fs.statSync(externalMp4A).size).toBe(sizeA);
      expect(fs.existsSync(externalMp4B)).toBe(true);
      expect(fs.statSync(externalMp4B).size).toBe(sizeB);
    } finally {
      await server.stop();
    }
  });

  test("Scenario 5: Job Cancellation, Abrupt Server Crash Recovery & Zero Orphan Process Audit @tier4 @ef3 @ef7 @ef10 @ef12", async ({
    playwright,
    mediaFixtures,
  }) => {
    test.setTimeout(240_000);
    const baselinePids = await snapshotProcessIds();
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-scenario5-")
    );
    const mp4Path = mediaFixtures.generateStandardMp4("scenario5-30s.mp4", {
      durationSec: 30,
    });
    const srtPath = mediaFixtures.generateSrtFile("scenario5-30s.srt");
    let projectId = "";
    let crashJobId = "";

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
          const project = await createProject(api1, {
            title: "Scenario 5 Cancel & Crash Recovery",
          });
          projectId = project.id;

          await uploadLocalMedia(api1, projectId, {
            videoPath: mp4Path,
            subtitlePath: srtPath,
            ownershipConfirmed: true,
          });
          const ready = await pollAgentsReady(api1, projectId);
          const candId = ready.candidates[0]!.id;

          // Phase A: Cancel mid-flight render & retry to completion
          let cancelledJobId = "";
          let lastJobId = "";
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const renderRes = await api1.post(
              `/api/projects/${projectId}/candidates/${candId}/render`,
              { data: attempt === 0 ? {} : { force: true } }
            );
            expect([200, 202]).toContain(renderRes.status());
            const renderBody = (await renderRes.json()) as {
              job: ProcessingJobDto;
            };
            lastJobId = renderBody.job.id;

            const cancelRes = await api1.post(`/api/jobs/${lastJobId}/cancel`);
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

          await assertNoOrphanProcesses(baselinePids);

          if (cancelledJobId) {
            const retried = await retryJob(api1, cancelledJobId);
            expect(retried.status).toBe("QUEUED");
            const terminal = await pollUntilJobTerminal(
              api1,
              projectId,
              cancelledJobId,
              { timeoutMs: 120_000 }
            );
            expect(terminal.status).toBe("SUCCEEDED");
          } else {
            const terminal = await pollUntilJobTerminal(
              api1,
              projectId,
              lastJobId,
              { timeoutMs: 120_000 }
            );
            expect(terminal.status).toBe("SUCCEEDED");
          }

          // Phase B: Enqueue a fresh render and kill server abruptly mid-execution
          const crashRenderRes = await api1.post(
            `/api/projects/${projectId}/candidates/${candId}/render`,
            { data: { force: true } }
          );
          expect([200, 202]).toContain(crashRenderRes.status());
          const crashRenderBody = (await crashRenderRes.json()) as {
            job: ProcessingJobDto;
          };
          crashJobId = crashRenderBody.job.id;
          await new Promise((resolve) => setTimeout(resolve, 250));
        } finally {
          await api1.dispose();
        }
      } finally {
        await server1.stop();
      }

      // Abrupt termination must leave zero orphan FFmpeg/ffprobe/whisper/bridge processes
      await assertNoOrphanProcesses(baselinePids);

      // Reboot on same sharedDataDir: embedded worker recovers stale PROCESSING jobs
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
          for (const job of detail.jobs) {
            if (job.status === "QUEUED" || job.status === "PROCESSING") {
              const term = await pollUntilJobTerminal(api2, projectId, job.id, {
                timeoutMs: 120_000,
              });
              expect(["SUCCEEDED", "FAILED", "CANCELLED"]).toContain(
                term.status
              );
            }
          }

          const finalDetail = await getProject(api2, projectId);
          expect(
            finalDetail.jobs.some((j) => j.status === "PROCESSING")
          ).toBe(false);
          const recoveredCrashJob = finalDetail.jobs.find(
            (j) => j.id === crashJobId
          );
          expect(recoveredCrashJob).toBeTruthy();
          expect(["SUCCEEDED", "FAILED", "CANCELLED"]).toContain(
            recoveredCrashJob!.status
          );

          // Verify renders directly without pollRendersPassed aborting if crashed Render #2 settled FAILED
          let passedRenders: ExtendedRenderOutput[] = [];
          await expect
            .poll(
              async () => {
                const rendersRes = await api2.get(
                  `/api/projects/${projectId}/renders`
                );
                if (!rendersRes.ok()) return 0;
                const payload = (await rendersRes.json()) as {
                  renders: ExtendedRenderOutput[];
                };
                const stillActive = payload.renders.some(
                  (r) => r.status === "QUEUED" || r.status === "PROCESSING"
                );
                if (stillActive) return 0;
                passedRenders = payload.renders.filter(
                  (r) =>
                    r.status === "SUCCEEDED" &&
                    (!r.qcStatus || r.qcStatus === "PASSED")
                );
                return passedRenders.length;
              },
              { timeout: 30_000 }
            )
            .toBeGreaterThanOrEqual(1);

          expect(passedRenders[0]?.downloadUrl).toBeTruthy();
          if (passedRenders[0]?.qcStatus) {
            expect(passedRenders[0].qcStatus).toBe("PASSED");
          }
          const dlRes = await api2.get(passedRenders[0]!.downloadUrl!);
          expect(dlRes.status()).toBe(200);
          const outMp4 = mediaFixtures.filePath("scenario5-recovered.mp4");
          fs.writeFileSync(outMp4, await dlRes.body());
          const probed = mediaFixtures.probeMedia(outMp4);
          expect(probed.hasVideo).toBe(true);
          expect(probed.hasAudio).toBe(true);

          await deleteProject(api2, projectId);
        } finally {
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      await assertNoOrphanProcesses(baselinePids);
      removeDirSafe(sharedDataDir);
    }
  });

  test("Scenario 6: Electron Desktop Shell & Loopback Security End-to-End Flow @tier4 @ef4 @ef11 @ef12", async ({
    playwright,
    browser,
    mediaFixtures,
  }) => {
    test.setTimeout(240_000);
    const baselinePids = await snapshotProcessIds();
    const desktopToken = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({
      desktopToken,
      env: { CLIPFORGE_DESKTOP: "1" },
    });

    try {
      const unauthedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      const wrongTokenApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders("invalid-desktop-token"),
      });
      const authedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(desktopToken),
      });

      const trustedCtx = await browser.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(desktopToken),
      });
      const trustedPage = await trustedCtx.newPage();
      const { consoleErrors, pageErrors } = attachErrorListeners(trustedPage);
      let projectId = "";

      try {
        // 1. Unauthenticated / wrong-token clients blocked with 401
        for (const badClient of [unauthedApi, wrongTokenApi]) {
          expect((await badClient.get("/api/projects")).status()).toBe(401);
          expect((await badClient.get("/api/settings")).status()).toBe(401);
          expect((await badClient.get("/api/auth/me")).status()).toBe(401);
        }
        const healthRes = await unauthedApi.get("/api/health");
        expect(healthRes.status()).toBe(200);
        expect(await healthRes.text()).not.toContain(desktopToken);

        // 2. Trusted renderer context with X-ClipForge-Desktop-Token accesses pages seamlessly
        for (const route of ["/", "/settings", "/projects/new"]) {
          const res = await trustedPage.goto(route);
          expect(res?.status()).toBe(200);
        }
        await trustedPage.goto("/");
        await expect(
          trustedPage.getByRole("heading", { name: "ClipForge Studio" })
        ).toBeVisible();
        await expect(
          trustedPage.locator('button[aria-label="Sign out"]')
        ).toHaveCount(0);

        // Verify web-mode absence of window.clipforgeDesktop & Node globals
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

        // 3. Create project, upload, run pipeline, render, verify signed /api/files & probeMedia
        const project = await createProject(
          authedApi,
          { title: "Scenario 6 Desktop Security Flow" },
          { desktopToken }
        );
        projectId = project.id;

        const mp4Path = mediaFixtures.generateStandardMp4("scenario6.mp4", {
          durationSec: 10,
        });
        const srtPath = mediaFixtures.generateSrtFile("scenario6.srt");
        await uploadLocalMedia(authedApi, projectId, {
          videoPath: mp4Path,
          subtitlePath: srtPath,
          ownershipConfirmed: true,
          desktopToken,
        });
        const ready = await pollAgentsReady(authedApi, projectId, {
          desktopToken,
        });
        await authedApi.post(
          `/api/projects/${projectId}/candidates/${ready.candidates[0]!.id}/render`,
          { data: {} }
        );
        const renders = await pollRendersPassed(authedApi, projectId, {
          expectedCount: 1,
          desktopToken,
        });
        const downloadUrl = renders[0]!.downloadUrl!;
        expect(downloadUrl).toBeTruthy();

        const signedRes = await unauthedApi.get(downloadUrl);
        expect([200, 206]).toContain(signedRes.status());
        const savedMp4 = mediaFixtures.filePath("scenario6-signed.mp4");
        fs.writeFileSync(savedMp4, await signedRes.body());
        const probed = mediaFixtures.probeMedia(savedMp4);
        expect(probed.videoCodec).toBe("h264");
        expect(probed.audioCodec).toBe("aac");

        const unsignedPath = new URL(downloadUrl, server.baseUrl).pathname;
        expect([401, 403]).toContain(
          (await unauthedApi.get(unsignedPath)).status()
        );

        // 4. Verify graceful web Download MP4 fallback AND injected window.clipforgeDesktop bridge contract
        await trustedPage.goto(`/projects/${projectId}/renders`);
        await expect(
          trustedPage.getByRole("link", { name: "Download MP4" }).first()
        ).toBeVisible();

        await trustedPage.addInitScript(() => {
          const calls: string[] = [];
          (window as unknown as Record<string, unknown>).__s6DesktopCalls =
            calls;
          (window as unknown as Record<string, unknown>).clipforgeDesktop = {
            isDesktop: true,
            openVideoDialog: async () => ({ canceled: true }),
            openSubtitleDialog: async () => ({ canceled: true }),
            getPathForDroppedFile: () => null,
            saveFileDialog: async () => {
              calls.push("saveFileDialog");
              return {
                canceled: false,
                filePath: "C:\\Users\\Creator\\Videos\\ClipForge\\s6.mp4",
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
              return { ok: true, bytesWritten: 8192 };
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

        await trustedPage.reload();
        await trustedPage.getByRole("button", { name: /Save As/i }).first().click();
        await trustedPage
          .getByRole("button", { name: /Export All/i })
          .first()
          .click();
        await expect
          .poll(async () =>
            trustedPage.evaluate(
              () =>
                (window as unknown as { __s6DesktopCalls?: string[] })
                  .__s6DesktopCalls ?? []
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

        // 5. Conditionally validate packaged win-unpacked/ClipForge.exe ONLY if built on disk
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

          const isolatedAppData = fs.mkdtempSync(
            path.join(os.tmpdir(), "clipforge-s6-packaged-")
          );
          const isolatedDataDir = path.join(isolatedAppData, "ClipForge");
          fs.mkdirSync(isolatedDataDir, { recursive: true });
          const exeChild = spawn(packagedExe, [], {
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
            let readyOnDisk = false;
            while (Date.now() < deadline) {
              if (fs.existsSync(logFile) && fs.existsSync(dbFile)) {
                readyOnDisk = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 300));
            }
            expect(readyOnDisk).toBe(true);
          } finally {
            if (exeChild.pid) {
              await killProcessTree(exeChild.pid);
            }
            removeDirSafe(isolatedAppData);
          }
        }

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        if (projectId) {
          await deleteProject(authedApi, projectId, { desktopToken });
        }
        await trustedCtx.close();
        await unauthedApi.dispose();
        await wrongTokenApi.dispose();
        await authedApi.dispose();
      }
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baselinePids);
    }
  });
});
