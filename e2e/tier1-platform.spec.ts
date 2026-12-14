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
  patchSettings,
  pollAgentsReady,
  pollUntilJobTerminal,
  retryJob,
  uploadLocalMedia,
  waitForHealth,
  type ProcessingJobDto,
} from "./helpers/api-client";
import { bootIsolatedServer, expect, test } from "./helpers/clipforge-fixture";
import {
  assertNoOrphanProcesses,
  snapshotProcessIds,
} from "./helpers/process-audit";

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

async function expectSettingControlValue(
  page: Page,
  opts: {
    attrSelector: string;
    labelPattern: RegExp;
    expectedValue: string;
  }
): Promise<void> {
  const candidate = page
    .locator(opts.attrSelector)
    .or(page.getByLabel(opts.labelPattern))
    .first();
  await expect(candidate).toBeAttached();
  const tag = await candidate.evaluate((el) => el.tagName.toLowerCase());
  const type = await candidate.getAttribute("type");
  if (tag === "input" && type === "radio") {
    const radioName = await candidate.getAttribute("name");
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
  await expect(candidate).toHaveValue(opts.expectedValue);
}

function readSecretsValues(configDir: string): string[] {
  const secretsPath = path.join(configDir, "secrets.json");
  if (!fs.existsSync(secretsPath)) return [];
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
}

test.describe("Tier 1 Platform Happy Paths (EF1–EF6) @tier1", () => {
  // =========================================================================
  // EF1: Health, Resilient Config & Data Root (@tier1 @ef1)
  // =========================================================================

  test("EF1-T1-1: fresh CLIPFORGE_DATA_DIR initializes required directory tree @tier1 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const health = await waitForHealth(api);
        expect(health.db).toBe("connected");
      } finally {
        await api.dispose();
      }

      for (const rel of [
        "db",
        "storage",
        path.join("models", "whisper"),
        "config",
        "logs",
      ]) {
        const target = path.join(server.dataDir, rel);
        expect(
          fs.existsSync(target),
          `Expected directory ${target} to exist`
        ).toBe(true);
        expect(fs.statSync(target).isDirectory()).toBe(true);
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T1-2: /api/health reports sqlite queue, connected db, alive worker, and agent runtime @tier1 @ef1", async ({
    api,
  }) => {
    const res = await api.get("/api/health");
    expect(res.status()).toBe(200);
    const health = (await res.json()) as {
      status: string;
      db: string;
      queue?: string;
      workerAlive: boolean;
      warnings?: string[];
      timestamp: string;
      agentRuntime?: {
        activeProviderId: string;
        providers: Array<{ id: string; available: boolean }>;
      };
    };

    expect(health.status).toBe("ok");
    expect(health.db).toBe("connected");
    expect(health.queue).toBe("sqlite");
    expect(health.workerAlive).toBe(true);
    expect(Array.isArray(health.warnings)).toBe(true);
    for (const warning of health.warnings ?? []) {
      expect(warning).not.toMatch(
        /Invalid .* configuration|falling back to|weak or a placeholder|not a SQLite/i
      );
    }
    expect(Number.isNaN(Date.parse(health.timestamp))).toBe(false);
    expect(health.agentRuntime).toBeDefined();
    expect(
      health.agentRuntime?.providers.find((p) => p.id === "deterministic")
        ?.available
    ).toBe(true);
  });

  test("EF1-T1-3: first launch auto-generates persistent AUTH_SECRET and STORAGE_SIGNING_SECRET in config @tier1 @ef1", async ({
    playwright,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef1-secrets-")
    );
    try {
      const server1 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      let firstSecrets: string[] = [];
      try {
        const api = await playwright.request.newContext({
          baseURL: server1.baseUrl,
        });
        try {
          await waitForHealth(api);
        } finally {
          await api.dispose();
        }
        firstSecrets = readSecretsValues(path.join(sharedDataDir, "config"));
        expect(firstSecrets.length).toBeGreaterThanOrEqual(2);
        for (const secret of firstSecrets) {
          expect(secret.length).toBeGreaterThanOrEqual(32);
          expect(secret).not.toContain("clipforge-local-dev");
        }
      } finally {
        await server1.stop();
      }

      const server2 = await bootIsolatedServer({
        dataDir: sharedDataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const secondSecrets = readSecretsValues(
          path.join(sharedDataDir, "config")
        );
        expect(secondSecrets).toEqual(firstSecrets);
      } finally {
        await server2.stop();
      }
    } finally {
      fs.rmSync(sharedDataDir, { recursive: true, force: true });
    }
  });

  test("EF1-T1-4: structured log file is created in logs/clipforge.log without leaking secrets @tier1 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        await waitForHealth(api);
        const projRes = await api.get("/api/projects");
        expect(projRes.status()).toBe(200);
      } finally {
        await api.dispose();
      }

      const logPath = path.join(server.dataDir, "logs", "clipforge.log");
      expect(fs.existsSync(logPath)).toBe(true);
      const logContent = fs.readFileSync(logPath, "utf8");
      expect(logContent.trim().length).toBeGreaterThan(0);

      const secrets = readSecretsValues(path.join(server.dataDir, "config"));
      for (const secret of secrets) {
        expect(logContent).not.toContain(secret);
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T1-5: default local providers resolve cleanly with zero external cloud keys @tier1 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer({
      env: {
        GEMINI_API_KEY: "",
        OPENAI_API_KEY: "",
      },
    });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const health = await waitForHealth(api);
        expect(health.status).toBe("ok");
        expect(health.storageDriver).toBe("local");
        expect(["whisper-local", "dev"]).toContain(health.transcriptProvider);
        expect(health.aiProvider).toBe("heuristic");
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  // =========================================================================
  // EF2: Embedded SQLite WAL Persistence & Auto-Init (@tier1 @ef2)
  // =========================================================================

  test("EF2-T1-1: zero-touch SQLite DB auto-created in db/clipforge.db with WAL mode active @tier1 @ef2", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const created = await createProject(api, {
          title: "WAL Probe Project",
        });
        expect(created.id).toBeTruthy();

        const dbFile = path.join(server.dataDir, "db", "clipforge.db");
        expect(fs.existsSync(dbFile)).toBe(true);
        expect(fs.statSync(dbFile).size).toBeGreaterThan(0);

        const header = Buffer.alloc(20);
        const fd = fs.openSync(dbFile, "r");
        try {
          fs.readSync(fd, header, 0, 20, 0);
        } finally {
          fs.closeSync(fd);
        }
        expect(header.subarray(0, 15).toString("ascii")).toBe(
          "SQLite format 3"
        );
        const isWalHeader = header[18] === 2 && header[19] === 2;
        const walExists = fs.existsSync(`${dbFile}-wal`);
        const shmExists = fs.existsSync(`${dbFile}-shm`);
        expect(isWalHeader || walExists || shmExists).toBe(true);

        await deleteProject(api, created.id);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF2-T1-2: demo project and Json array fields (tags, dependsOnTaskIds) serialize as arrays @tier1 @ef2", async ({
    api,
    mediaFixtures,
  }) => {
    const demoRes = await api.get("/api/projects/demo-sample-creator-podcast");
    if (demoRes.status() === 200) {
      const demo = (await demoRes.json()) as {
        project: { isDemoData: boolean };
        candidates: Array<{ tags: unknown }>;
        latestWorkflowRun: {
          tasks: Array<{ dependsOnTaskIds: unknown }>;
        } | null;
      };
      expect(demo.project.isDemoData).toBe(true);
      expect(demo.candidates.length).toBeGreaterThan(0);
      for (const candidate of demo.candidates) {
        expect(Array.isArray(candidate.tags)).toBe(true);
      }
      if (demo.latestWorkflowRun) {
        for (const task of demo.latestWorkflowRun.tasks) {
          expect(Array.isArray(task.dependsOnTaskIds)).toBe(true);
        }
      }
      return;
    }

    const project = await createProject(api, {
      title: "JSON Array Serialization Probe",
    });
    try {
      const mp4 = mediaFixtures.generateStandardMp4("json-probe.mp4", {
        durationSec: 12,
      });
      const srt = mediaFixtures.generateSrtFile("json-probe.srt");
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });
      const detail = await pollAgentsReady(api, project.id);
      expect(detail.candidates.length).toBeGreaterThan(0);
      for (const candidate of detail.candidates) {
        expect(Array.isArray(candidate.tags)).toBe(true);
      }
      if (detail.latestWorkflowRun) {
        expect(detail.latestWorkflowRun.tasks.length).toBeGreaterThan(0);
        for (const task of detail.latestWorkflowRun.tasks) {
          expect(Array.isArray(task.dependsOnTaskIds)).toBe(true);
        }
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF2-T1-3: project CRUD persists title, editing brief, and enum settings in SQLite @tier1 @ef2", async ({
    api,
  }) => {
    const created = await createProject(api, {
      title: "CRUD Initial Title",
      description: "Initial brief",
      targetPlatform: "shorts",
      outputAspectRatio: "9:16",
      editingStyle: "viral_reaction",
      defaultCaptionTheme: "BOLD",
      desiredClipCount: 4,
      editingInstructions: "Keep energy high",
    });

    try {
      expect(created.title).toBe("CRUD Initial Title");
      expect(created.targetPlatform).toBe("shorts");
      expect(created.outputAspectRatio).toBe("9:16");
      expect(created.editingStyle).toBe("viral_reaction");
      expect(created.desiredClipCount).toBe(4);

      const patchRes = await api.patch(`/api/projects/${created.id}`, {
        data: {
          title: "CRUD Updated Title",
          editingInstructions: "Focus on tutorial highlights",
          desiredClipCount: 5,
        },
      });
      expect(patchRes.status()).toBe(200);

      const detail = await getProject(api, created.id);
      expect(detail.project.title).toBe("CRUD Updated Title");
      expect(detail.project.editingInstructions).toBe(
        "Focus on tutorial highlights"
      );
      expect(detail.project.desiredClipCount).toBe(5);

      const listRes = await api.get("/api/projects");
      expect(listRes.status()).toBe(200);
      const listBody = (await listRes.json()) as {
        projects: Array<{ id: string; title: string }>;
      };
      expect(
        listBody.projects.some(
          (p) => p.id === created.id && p.title === "CRUD Updated Title"
        )
      ).toBe(true);
    } finally {
      await deleteProject(api, created.id);
    }
  });

  test("EF2-T1-4: SQLite data persists across full server restart on same CLIPFORGE_DATA_DIR @tier1 @ef2", async ({
    playwright,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef2-restart-")
    );
    let projectId = "";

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
          const created = await createProject(api1, {
            title: "Restart Persist Project",
            description: "Original description",
          });
          projectId = created.id;
          const patchRes = await api1.patch(`/api/projects/${projectId}`, {
            data: { description: "Updated before shutdown" },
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
          const detail = await getProject(api2, projectId);
          expect(detail.project.id).toBe(projectId);
          expect(detail.project.title).toBe("Restart Persist Project");
          expect(detail.project.description).toBe("Updated before shutdown");
        } finally {
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      fs.rmSync(sharedDataDir, { recursive: true, force: true });
    }
  });

  test("EF2-T1-5: concurrent UI/API reads and writes succeed under SQLite WAL without SQLITE_BUSY @tier1 @ef2", async ({
    api,
  }) => {
    const createdIds: string[] = [];
    try {
      const writePromises = Array.from({ length: 10 }, (_, idx) =>
        api.post("/api/projects", {
          data: { title: `WAL Concurrency ${idx}` },
        })
      );
      const readProjectsPromises = Array.from({ length: 10 }, () =>
        api.get("/api/projects")
      );
      const healthPromises = Array.from({ length: 5 }, () =>
        api.get("/api/health")
      );

      const responses = await Promise.all([
        ...writePromises,
        ...readProjectsPromises,
        ...healthPromises,
      ]);

      for (const res of responses) {
        expect([200, 201]).toContain(res.status());
      }

      for (let i = 0; i < 10; i += 1) {
        const body = (await responses[i].json()) as {
          project: { id: string };
        };
        createdIds.push(body.project.id);
      }

      const listRes = await api.get("/api/projects");
      expect(listRes.status()).toBe(200);
      const listJson = (await listRes.json()) as {
        projects: Array<{ id: string }>;
      };
      const existingIds = new Set(listJson.projects.map((p) => p.id));
      for (const id of createdIds) {
        expect(existingIds.has(id)).toBe(true);
      }
    } finally {
      await Promise.all(createdIds.map((id) => deleteProject(api, id)));
    }
  });

  // =========================================================================
  // EF3: Embedded Persistent Job Queue & Worker Lifecycle (@tier1 @ef3)
  // =========================================================================

  test("EF3-T1-1: embedded worker auto-starts with server and shows Worker ready in UI @tier1 @ef3", async ({
    api,
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const health = await waitForHealth(api);
    expect(health.workerAlive).toBe(true);
    expect(health.queue).toBe("sqlite");

    await page.goto("/");
    await expect(page.getByText("Worker ready")).toBeVisible();
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("EF3-T1-2: upload enqueues EXTRACT_AND_TRANSCRIBE job and embedded worker completes pipeline @tier1 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Embedded Worker Pipeline Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("worker-probe.mp4", {
        durationSec: 12,
      });
      const srt = mediaFixtures.generateSrtFile("worker-probe.srt");
      const uploaded = await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });

      expect(uploaded.job.type).toBe("EXTRACT_AND_TRANSCRIBE");
      expect(["QUEUED", "PROCESSING", "SUCCEEDED"]).toContain(
        uploaded.job.status
      );

      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        uploaded.job.id
      );
      expect(terminal.status).toBe("SUCCEEDED");

      const detail = await pollAgentsReady(api, project.id);
      expect(detail.transcriptSegments.length).toBeGreaterThan(0);
      expect(detail.candidates.length).toBeGreaterThan(0);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T1-3: job cancel endpoint aborts active or queued job and leaves zero orphan processes @tier1 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const baselinePids = await snapshotProcessIds();
    const project = await createProject(api, {
      title: "Job Cancel Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("cancel-probe.mp4", {
        durationSec: 30,
      });
      const srt = mediaFixtures.generateSrtFile("cancel-probe.srt");
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const firstCandidate = ready.candidates[0];
      expect(firstCandidate).toBeTruthy();

      let targetJobId = "";
      let cancelStatus = 0;
      let cancelledJob: ProcessingJobDto | null = null;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const renderRes = await api.post(
          `/api/projects/${project.id}/candidates/${firstCandidate.id}/render`,
          { data: { force: true } }
        );
        expect([200, 202]).toContain(renderRes.status());
        const renderJson = (await renderRes.json()) as {
          job: ProcessingJobDto;
        };
        targetJobId = renderJson.job.id;

        const cancelRes = await api.post(`/api/jobs/${targetJobId}/cancel`);
        cancelStatus = cancelRes.status();
        if (cancelStatus === 200) {
          const cancelledBody = (await cancelRes.json()) as {
            job: ProcessingJobDto;
          };
          cancelledJob = cancelledBody.job;
          break;
        }
      }

      expect(cancelStatus).toBe(200);
      expect(cancelledJob?.status).toBe("CANCELLED");

      const jobsRes = await api.get(`/api/projects/${project.id}/jobs`);
      const jobsJson = (await jobsRes.json()) as {
        jobs: ProcessingJobDto[];
      };
      const found = jobsJson.jobs.find((j) => j.id === targetJobId);
      expect(found?.status).toBe("CANCELLED");

      await assertNoOrphanProcesses(baselinePids);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T1-4: job retry endpoint re-queues a cancelled job and runs it to SUCCEEDED @tier1 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Job Retry Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("retry-probe.mp4", {
        durationSec: 30,
      });
      const srt = mediaFixtures.generateSrtFile("retry-probe.srt");
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const firstCandidate = ready.candidates[0];
      expect(firstCandidate).toBeTruthy();

      let targetJobId = "";
      let cancelStatus = 0;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const renderRes = await api.post(
          `/api/projects/${project.id}/candidates/${firstCandidate.id}/render`,
          { data: { force: true } }
        );
        expect([200, 202]).toContain(renderRes.status());
        const renderJson = (await renderRes.json()) as {
          job: ProcessingJobDto;
        };
        targetJobId = renderJson.job.id;

        const cancelRes = await api.post(`/api/jobs/${targetJobId}/cancel`);
        cancelStatus = cancelRes.status();
        if (cancelStatus === 200) {
          break;
        }
      }
      expect(cancelStatus).toBe(200);

      const retried = await retryJob(api, targetJobId);
      expect(["QUEUED", "PROCESSING", "SUCCEEDED"]).toContain(retried.status);

      const terminal = await pollUntilJobTerminal(api, project.id, targetJobId, {
        timeoutMs: 120_000,
      });
      expect(terminal.status).toBe("SUCCEEDED");
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T1-5: render endpoint honors idempotencyKey reuse and force override @tier1 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Render Idempotency Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("idempotency-probe.mp4", {
        durationSec: 12,
      });
      const srt = mediaFixtures.generateSrtFile("idempotency-probe.srt");
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candidate = ready.candidates[0];
      expect(candidate).toBeTruthy();

      const firstRes = await api.post(
        `/api/projects/${project.id}/candidates/${candidate.id}/render`,
        { data: {} }
      );
      expect(firstRes.status()).toBe(202);
      const firstBody = (await firstRes.json()) as {
        reused: boolean;
        renderOutput: { id: string };
        job: ProcessingJobDto;
      };
      expect(firstBody.reused).toBe(false);

      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        firstBody.job.id,
        { timeoutMs: 120_000 }
      );
      expect(terminal.status).toBe("SUCCEEDED");

      const secondRes = await api.post(
        `/api/projects/${project.id}/candidates/${candidate.id}/render`,
        { data: {} }
      );
      expect(secondRes.status()).toBe(200);
      const secondBody = (await secondRes.json()) as {
        reused: boolean;
        renderOutput: { id: string };
      };
      expect(secondBody.reused).toBe(true);
      expect(secondBody.renderOutput.id).toBe(firstBody.renderOutput.id);

      const forceRes = await api.post(
        `/api/projects/${project.id}/candidates/${candidate.id}/render`,
        { data: { force: true } }
      );
      expect(forceRes.status()).toBe(202);
      const forceBody = (await forceRes.json()) as {
        reused: boolean;
        renderOutput: { id: string };
        job: ProcessingJobDto;
      };
      expect(forceBody.reused).toBe(false);
      expect(forceBody.renderOutput.id).not.toBe(firstBody.renderOutput.id);
      await pollUntilJobTerminal(api, project.id, forceBody.job.id, {
        timeoutMs: 120_000,
      });
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF4: Personal Desktop Auto-Auth & Loopback Security (@tier1 @ef4)
  // =========================================================================

  test("EF4-T1-1: fresh browser context auto-authenticates on / with zero /login redirect and httpOnly session @tier1 @ef4", async ({
    browser,
    baseUrl,
  }) => {
    const context = await browser.newContext({ baseURL: baseUrl });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    try {
      await page.goto("/");
      await expect(page).toHaveURL(/\/$/);
      await expect(
        page.getByRole("heading", { name: "ClipForge Studio" })
      ).toBeVisible();

      const docCookie = await page.evaluate(() => document.cookie);
      expect(docCookie).not.toContain("clipforge_session");

      await page.reload();
      await expect(page).toHaveURL(/\/$/);
      await expect(
        page.getByRole("heading", { name: "ClipForge Studio" })
      ).toBeVisible();

      const meRes = await page.request.get("/api/auth/me");
      expect(meRes.status()).toBe(200);
      const meBody = (await meRes.json()) as {
        user: { id: string; email: string } | null;
      };
      expect(meBody.user).not.toBeNull();
      expect(meBody.user?.id).toBeTruthy();
      expect(meBody.user?.email).toBeTruthy();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("EF4-T1-2: deep-links and seeded demo project guardrails work directly under auto-auth @tier1 @ef4", async ({
    browser,
    baseUrl,
    api,
  }) => {
    const context = await browser.newContext({ baseURL: baseUrl });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    try {
      const newProjRes = await page.goto("/projects/new");
      expect(newProjRes?.status()).toBe(200);
      await expect(page).toHaveURL(/\/projects\/new$/);

      const settingsRes = await page.goto("/settings");
      expect(settingsRes?.status()).toBe(200);
      await expect(page).toHaveURL(/\/settings$/);

      const demoCheck = await api.get(
        "/api/projects/demo-sample-creator-podcast"
      );
      if (demoCheck.status() === 200) {
        await page.goto("/projects/demo-sample-creator-podcast");
        await expect(page).toHaveURL(/\/projects\/demo-sample-creator-podcast$/);
        await expect(
          page.getByText("Sample Demo Project (Metadata Only)")
        ).toBeVisible();

        await page.getByRole("button", { name: "Agents", exact: true }).click();
        await expect(
          page.getByRole("button", { name: /Start Agents|Re-run Agents/ })
        ).toBeDisabled();
        await expect(
          page.getByText("Agent Runtime Backends (Live Check)")
        ).toBeVisible();

        await page
          .getByRole("button", { name: "Properties", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: /^Render / })
        ).toBeDisabled();

        await page.getByRole("link", { name: /Full Clip View/ }).click();
        await expect(page).toHaveURL(
          /\/projects\/demo-sample-creator-podcast\/clips\//
        );
        await expect(
          page.getByRole("heading", { name: "Clip Editor" })
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: /^Render / })
        ).toBeDisabled();

        await page.getByRole("link", { name: /Render Outputs/ }).click();
        await expect(page).toHaveURL(
          /\/projects\/demo-sample-creator-podcast\/renders$/
        );
        await expect(page.getByText("No renders started yet")).toBeVisible();
      }

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("EF4-T1-3: header theme toggle, quick upload modal, responsive mobile nav, and history navigation work @tier1 @ef4", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const wasDark = await page.evaluate(() =>
      document.documentElement.classList.contains("dark")
    );
    await page.locator('button[aria-label^="Switch to "]').click();
    const afterToggle = await page.evaluate(() =>
      document.documentElement.classList.contains("dark")
    );
    expect(afterToggle).toBe(!wasDark);
    await page.reload();
    expect(
      await page.evaluate(() =>
        document.documentElement.classList.contains("dark")
      )
    ).toBe(!wasDark);
    await page.locator('button[aria-label^="Switch to "]').click();

    await page.getByRole("button", { name: "Quick Upload Modal" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close modal" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    const homeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(homeOverflow).toBe(false);

    const mobileNav = page.getByRole("navigation", {
      name: "Mobile navigation",
    });
    await expect(mobileNav).toBeVisible();
    await mobileNav.getByRole("link", { name: "New Project" }).click();
    await expect(page).toHaveURL(/\/projects\/new$/);

    const newProjOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(newProjOverflow).toBe(false);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/projects\/new$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("EF4-T1-4: server with CLIPFORGE_DESKTOP_TOKEN accepts requests carrying X-ClipForge-Desktop-Token @tier1 @ef4", async ({
    playwright,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken: token });
    try {
      const authedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(token),
      });
      try {
        expect((await authedApi.get("/api/projects")).status()).toBe(200);
        expect((await authedApi.get("/api/auth/me")).status()).toBe(200);
        expect((await authedApi.get("/api/settings")).status()).toBe(200);
      } finally {
        await authedApi.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF4-T1-5: signed /api/files URL serves media to unauthenticated request when signature is valid @tier1 @ef4", async ({
    api,
    playwright,
    baseUrl,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Signed Media Access Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("signed-media.mp4", {
        durationSec: 6,
      });
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        ownershipConfirmed: true,
      });

      const detail = await getProject(api, project.id);
      const playbackUrl = detail.project.sourceVideo?.playbackUrl;
      expect(playbackUrl).toBeTruthy();

      const anonApi = await playwright.request.newContext({ baseURL: baseUrl });
      try {
        const res = await anonApi.get(playbackUrl!, {
          headers: { Range: "bytes=0-1023" },
        });
        expect([200, 206]).toContain(res.status());
        expect(res.headers()["accept-ranges"]).toBe("bytes");
        const bytes = await res.body();
        expect(bytes.length).toBeGreaterThan(0);
      } finally {
        await anonApi.dispose();
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF5: Studio Settings & Encrypted Secrets Persistence (@tier1 @ef5)
  // =========================================================================

  test("EF5-T1-1: header Settings link navigates to /settings and renders configuration sections @tier1 @ef5", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.goto("/");
    const settingsLink = page
      .locator("header")
      .getByRole("link", { name: /Settings/i })
      .first();
    await expect(settingsLink).toBeVisible();
    await settingsLink.click();

    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByText(/Transcription/i).first()).toBeVisible();
    await expect(
      page.getByText(/AI Editing Agents|Agents/i).first()
    ).toBeVisible();
    await expect(
      page.getByText(/Video Rendering|Hardware|Encoder/i).first()
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("EF5-T1-2: GET /api/settings returns valid local-first defaults and secret status flags @tier1 @ef5", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const settings = await getSettings(api);
        expect(["whisper-local", "dev", "gemini", "openai"]).toContain(
          settings.transcriptProvider
        );
        expect(["tiny", "base", "small"]).toContain(settings.whisperModel);
        expect([
          "auto",
          "antigravity-sdk",
          "local-ollama",
          "deterministic",
          "gemini",
        ]).toContain(settings.agentProvider);
        expect([
          "auto",
          "h264_nvenc",
          "h264_amf",
          "h264_qsv",
          "libx264",
        ]).toContain(settings.videoEncoder);
        expect(settings.hasGeminiApiKey).toBe(false);
        expect(settings.hasOpenaiApiKey).toBe(false);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF5-T1-3: PATCH /api/settings updates transcription, agent, encoder, and export dir preferences @tier1 @ef5", async ({
    api,
    page,
  }) => {
    const tempExportDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef5-export-")
    );
    try {
      const patchRes = await patchSettings(api, {
        transcriptProvider: "dev",
        whisperModel: "small",
        agentProvider: "deterministic",
        videoEncoder: "libx264",
        defaultExportDir: tempExportDir,
      });
      expect(patchRes.status).toBe(200);

      const settings = await getSettings(api);
      expect(settings.transcriptProvider).toBe("dev");
      expect(settings.whisperModel).toBe("small");
      expect(settings.agentProvider).toBe("deterministic");
      expect(settings.videoEncoder).toBe("libx264");
      expect(settings.defaultExportDir).toBe(tempExportDir);

      await page.goto("/settings");
      await page.reload();
      await expectSettingControlValue(page, {
        attrSelector: 'select[name*="encoder" i], select[id*="encoder" i]',
        labelPattern: /Video Encoder|Encoder/i,
        expectedValue: "libx264",
      });
      await expectSettingControlValue(page, {
        attrSelector:
          'select[name*="transcript" i], select[id*="transcript" i], input[name*="transcript" i]',
        labelPattern: /Transcription Provider|Transcript Provider/i,
        expectedValue: "dev",
      });
      await expectSettingControlValue(page, {
        attrSelector: 'select[name*="whisper" i], select[id*="whisper" i]',
        labelPattern: /Whisper Model/i,
        expectedValue: "small",
      });
      await expectSettingControlValue(page, {
        attrSelector:
          'select[name*="agent" i], select[id*="agent" i], input[name*="agent" i]',
        labelPattern: /Agent Provider|AI Editing Agent/i,
        expectedValue: "deterministic",
      });
      await expectSettingControlValue(page, {
        attrSelector: 'input[name*="export" i], input[id*="export" i]',
        labelPattern: /Default Export|Export Directory|Export Folder/i,
        expectedValue: tempExportDir,
      });
    } finally {
      fs.rmSync(tempExportDir, { recursive: true, force: true });
    }
  });

  test("EF5-T1-4: API keys saved via settings are encrypted at rest and masked in API and DOM responses @tier1 @ef5", async ({
    playwright,
    page,
  }) => {
    const geminiSecret = "AIzaSyTestSecretKey123456";
    const openaiSecret = "sk-test-openai-secret-987654";
    const server = await bootIsolatedServer();

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const res = await patchSettings(api, {
          geminiApiKey: geminiSecret,
          openaiApiKey: openaiSecret,
        });
        expect(res.status).toBe(200);

        const rawGetRes = await api.get("/api/settings");
        expect(rawGetRes.status()).toBe(200);
        const rawText = await rawGetRes.text();
        expect(rawText).not.toContain(geminiSecret);
        expect(rawText).not.toContain(openaiSecret);

        const settings = await getSettings(api);
        expect(settings.hasGeminiApiKey).toBe(true);
        expect(settings.hasOpenaiApiKey).toBe(true);
      } finally {
        await api.dispose();
      }

      await page.goto(`${server.baseUrl}/settings`);
      const domHtml = await page.content();
      expect(domHtml).not.toContain(geminiSecret);
      expect(domHtml).not.toContain(openaiSecret);

      const settingsFile = path.join(server.dataDir, "config", "settings.json");
      if (fs.existsSync(settingsFile)) {
        const diskText = fs.readFileSync(settingsFile, "utf8");
        expect(diskText).not.toContain(geminiSecret);
        expect(diskText).not.toContain(openaiSecret);
      }
    } finally {
      await server.stop();
    }
  });

  test("EF5-T1-5: settings and encrypted secret presence persist across server restart @tier1 @ef5", async ({
    playwright,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef5-restart-")
    );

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
          const patched = await patchSettings(api1, {
            agentProvider: "deterministic",
            videoEncoder: "libx264",
            geminiApiKey: "AIzaSyPersistKey0001",
          });
          expect(patched.status).toBe(200);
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
          const settings = await getSettings(api2);
          expect(settings.agentProvider).toBe("deterministic");
          expect(settings.videoEncoder).toBe("libx264");
          expect(settings.hasGeminiApiKey).toBe(true);
        } finally {
          await api2.dispose();
        }
      } finally {
        await server2.stop();
      }
    } finally {
      fs.rmSync(sharedDataDir, { recursive: true, force: true });
    }
  });

  test("EF5-T1-6: settings UI form submission persists changes end-to-end @tier1 @ef5", async ({
    page,
    api,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.goto("/settings");
    const encoderSelect = page
      .locator('select[name*="encoder" i], select[id*="encoder" i]')
      .first();
    if (await encoderSelect.isVisible().catch(() => false)) {
      await encoderSelect.selectOption("libx264");
    } else {
      const labeledEncoder = page.getByLabel(/Video Encoder|Encoder/i).first();
      await labeledEncoder.selectOption("libx264");
    }

    const saveBtn = page
      .getByRole("button", { name: /Save Settings|Save/i })
      .first();
    await saveBtn.click();

    await expect(
      page.getByText(/Settings saved|Saved/i).first()
    ).toBeVisible();

    await page.reload();
    const persisted = await getSettings(api);
    expect(persisted.videoEncoder).toBe("libx264");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  // =========================================================================
  // EF6: Local Media Import & Zero-Copy Workflows (@tier1 @ef6)
  // =========================================================================

  test("EF6-T1-1: /projects/new uploads synthetic MP4 + .srt sidecar, populates transcript, and serves source thumbnail @tier1 @ef6", async ({
    page,
    api,
    mediaFixtures,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const mp4 = mediaFixtures.generateStandardMp4("ui-upload.mp4", {
      durationSec: 12,
    });
    const srt = mediaFixtures.generateSrtFile("ui-upload.srt");

    let createdProjectId: string | null = null;
    try {
      await page.goto("/projects/new");
      await page.fill("#proj-title", "EF6 UI SRT Upload Project");
      await page.fill(
        "#proj-instructions",
        "Focus on retention hooks and workflow clarity."
      );
      await page.locator('input[type="file"][accept*=".mp4"]').setInputFiles(mp4);
      await page
        .locator('input[type="file"][accept=".srt,.vtt"]')
        .setInputFiles(srt);
      await page.getByLabel(/I own this video/i).check();

      const submitBtn = page.getByRole("button", { name: "Generate Clips" });
      await expect(submitBtn).toBeEnabled();
      await submitBtn.click();

      await page.waitForURL(/\/projects\/(?!new)[^/]+$/, { timeout: 30_000 });
      createdProjectId = page.url().split("/").pop() ?? null;
      expect(createdProjectId).toBeTruthy();

      const detail = await pollAgentsReady(api, createdProjectId!);
      expect(detail.project.sourceVideo?.width).toBe(1280);
      expect(detail.project.sourceVideo?.height).toBe(720);

      expect(detail.project.sourceVideo?.thumbnailUrl).toBeTruthy();
      const thumbRes = await api.get(detail.project.sourceVideo!.thumbnailUrl!);
      expect(thumbRes.status()).toBe(200);

      await page.getByRole("button", { name: "Transcript", exact: true }).click();
      await expect(
        page.locator("aside").last().getByText(/Stop spending four hours/)
      ).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (createdProjectId) {
        await deleteProject(api, createdProjectId);
      }
    }
  });

  test("EF6-T1-2: uploading .vtt subtitle sidecar parses cues into project transcript @tier1 @ef6", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "EF6 VTT Sidecar Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("vtt-probe.mp4", {
        durationSec: 10,
      });
      const vtt = mediaFixtures.generateVttFile("vtt-probe.vtt", [
        {
          start: "00:00:00.000",
          end: "00:00:04.500",
          text: "Unique WebVTT cue verification marker alpha.",
        },
        {
          start: "00:00:04.500",
          end: "00:00:09.000",
          text: "Second WebVTT cue marker beta.",
        },
      ]);

      const uploaded = await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: vtt,
        ownershipConfirmed: true,
      });
      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        uploaded.job.id
      );
      expect(terminal.status).toBe("SUCCEEDED");

      const detail = await getProject(api, project.id);
      const fullTranscript = detail.transcriptSegments
        .map((s) => s.text)
        .join(" ");
      expect(fullTranscript).toContain("Unique WebVTT cue verification marker alpha");
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T1-3: zero-copy local disk import references original MP4 without duplicating bytes into storage/ @tier1 @ef6", async ({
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
          "zero-copy-external.mp4",
          { durationSec: 18, width: 1280, height: 720, fps: 30 }
        );
        const sourceSize = fs.statSync(externalMp4).size;
        expect(sourceSize).toBeGreaterThan(100_000);

        const storageFilesBefore = new Set(
          collectFiles(path.join(server.dataDir, "storage")).map((f) => f.path)
        );
        const project = await createProject(api, {
          title: "Zero-Copy Reference Probe",
        });

        try {
          const imported = await importLocalPath(api, project.id, {
            filePath: externalMp4,
            copyToLibrary: false,
            ownershipConfirmed: true,
          });
          expect([200, 201]).toContain(imported.status);

          await pollAgentsReady(api, project.id);
          const detail = await getProject(api, project.id);
          expect(detail.project.sourceVideo?.width).toBe(1280);
          expect(detail.project.sourceVideo?.height).toBe(720);
          expect(detail.project.sourceVideo?.playbackUrl).toBeTruthy();

          const newStorageFiles = collectFiles(
            path.join(server.dataDir, "storage")
          ).filter((f) => !storageFilesBefore.has(f.path));
          const copiedSourceVideos = newStorageFiles.filter(
            (f) =>
              /\.(mp4|mov|mkv|webm)$/i.test(f.path) &&
              f.size >= sourceSize * 0.95
          );
          expect(copiedSourceVideos).toEqual([]);

          const streamRes = await api.get(
            detail.project.sourceVideo!.playbackUrl!,
            { headers: { Range: "bytes=0-1023" } }
          );
          expect([200, 206]).toContain(streamRes.status());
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

  test("EF6-T1-4: optional copyToLibrary=true copies source MP4 into storage/ so source removal preserves playback @tier1 @ef6", async ({
    api,
    mediaFixtures,
  }) => {
    const externalMp4 = mediaFixtures.generateStandardMp4(
      "copy-to-library.mp4",
      { durationSec: 10 }
    );
    const project = await createProject(api, {
      title: "Copy To Library Probe",
    });

    try {
      const imported = await importLocalPath(api, project.id, {
        filePath: externalMp4,
        copyToLibrary: true,
        ownershipConfirmed: true,
      });
      expect([200, 201]).toContain(imported.status);

      await pollAgentsReady(api, project.id);
      const detail = await getProject(api, project.id);
      const playbackUrl = detail.project.sourceVideo?.playbackUrl;
      expect(playbackUrl).toBeTruthy();

      fs.unlinkSync(externalMp4);
      expect(fs.existsSync(externalMp4)).toBe(false);

      const streamRes = await api.get(playbackUrl!, {
        headers: { Range: "bytes=0-1023" },
      });
      expect([200, 206]).toContain(streamRes.status());
      expect((await streamRes.body()).length).toBeGreaterThan(0);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T1-5: project rename persists across reload in Dashboard and Studio @tier1 @ef6", async ({
    page,
    api,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const project = await createProject(api, {
      title: "EF6 Initial Rename Target",
    });

    try {
      await page.goto(`/projects/${project.id}`);
      await page.getByRole("button", { name: "Rename project" }).click();
      await page.fill(
        'input[aria-label="Project title"]',
        "EF6 Studio Renamed Title"
      );
      await page
        .locator('input[aria-label="Project title"] ~ button', {
          hasText: "Save",
        })
        .click();
      await expect(page.getByText("Project title updated.")).toBeVisible();

      await page.reload();
      await expect(
        page.getByRole("heading", { name: "EF6 Studio Renamed Title" })
      ).toBeVisible();

      await page.goto("/");
      await expect(page.getByText("EF6 Studio Renamed Title")).toBeVisible();

      const detail = await getProject(api, project.id);
      expect(detail.project.title).toBe("EF6 Studio Renamed Title");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T1-6: deleting a zero-copy project removes DB and UI entry while leaving original disk video untouched @tier1 @ef6", async ({
    page,
    api,
    mediaFixtures,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const externalMp4 = mediaFixtures.generateStandardMp4(
      "preserve-on-delete.mp4",
      { durationSec: 8 }
    );
    const originalSize = fs.statSync(externalMp4).size;

    const project = await createProject(api, {
      title: "EF6 Delete Zero-Copy Target",
    });
    try {
      const imported = await importLocalPath(api, project.id, {
        filePath: externalMp4,
        copyToLibrary: false,
        ownershipConfirmed: true,
      });
      expect([200, 201]).toContain(imported.status);

      await page.goto("/");
      const projectCard = page.locator("article", {
        hasText: "EF6 Delete Zero-Copy Target",
      });
      await expect(projectCard).toBeVisible();

      page.once("dialog", (d) => d.accept());
      await projectCard
        .getByRole("button", { name: "Delete EF6 Delete Zero-Copy Target" })
        .click();
      await expect(projectCard).toBeHidden();

      await page.reload();
      await expect(projectCard).toBeHidden();

      const getRes = await api.get(`/api/projects/${project.id}`);
      expect(getRes.status()).toBe(404);

      expect(fs.existsSync(externalMp4)).toBe(true);
      expect(fs.statSync(externalMp4).size).toBe(originalSize);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });
});
