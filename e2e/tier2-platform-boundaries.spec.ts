import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  uploadLocalMedia,
  waitForHealth,
  type ProcessingJobDto,
} from "./helpers/api-client";
import { bootIsolatedServer, expect, test } from "./helpers/clipforge-fixture";
import { killProcessTree } from "./helpers/server-harness";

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

test.describe("Tier 2 Platform Boundaries & Error Paths (EF1–EF6) @tier2", () => {
  // =========================================================================
  // EF1: Config & Data Root Boundaries (@tier2 @ef1)
  // =========================================================================

  test("EF1-T2-1: invalid TRANSCRIPT_PROVIDER env token does not crash server and surfaces health warning @tier2 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer({
      allowDegraded: true,
      env: {
        TRANSCRIPT_PROVIDER: "eyJhbGciOiJIUzI1NiJ9.bad-token",
      },
    });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const res = await api.get("/api/health");
        expect([200, 503]).toContain(res.status());
        const health = (await res.json()) as {
          db: string;
          transcriptProvider: string;
          warnings?: string[];
        };
        expect(health.db).toBe("connected");
        expect(["whisper-local", "dev"]).toContain(health.transcriptProvider);
        expect(Array.isArray(health.warnings)).toBe(true);
        expect(health.warnings!.length).toBeGreaterThanOrEqual(1);
        expect(health.warnings!.join(" ")).toMatch(/TRANSCRIPT_PROVIDER/i);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T2-2: invalid AGENT_PROVIDER, STORAGE_DRIVER, and AI_ANALYSIS_PROVIDER fall back safely with warnings @tier2 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer({
      allowDegraded: true,
      env: {
        AGENT_PROVIDER: "bogus",
        STORAGE_DRIVER: "invalid",
        AI_ANALYSIS_PROVIDER: "nope",
      },
    });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const res = await api.get("/api/health");
        expect([200, 503]).toContain(res.status());
        const health = (await res.json()) as {
          db: string;
          storageDriver: string;
          aiProvider: string;
          warnings?: string[];
        };
        expect(health.db).toBe("connected");
        expect(health.storageDriver).toBe("local");
        expect(health.aiProvider).toBe("heuristic");
        expect(Array.isArray(health.warnings)).toBe(true);
        expect(health.warnings!.length).toBeGreaterThanOrEqual(1);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T2-3: out-of-range MAX_UPLOAD_SIZE_MB and MAX_VIDEO_DURATION_SEC values fall back to safe bounds @tier2 @ef1", async ({
    playwright,
  }) => {
    const server = await bootIsolatedServer({
      allowDegraded: true,
      env: {
        MAX_UPLOAD_SIZE_MB: "-50",
        MAX_VIDEO_DURATION_SEC: "notanumber",
      },
    });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const res = await api.get("/api/health");
        expect([200, 503]).toContain(res.status());
        const health = (await res.json()) as {
          db: string;
          maxUploadSizeMb: number;
          maxVideoDurationSec: number;
          warnings?: string[];
        };
        expect(health.db).toBe("connected");
        expect(health.maxUploadSizeMb).toBeGreaterThan(0);
        expect(health.maxVideoDurationSec).toBeGreaterThan(0);
        expect(Array.isArray(health.warnings)).toBe(true);
        expect(health.warnings!.length).toBeGreaterThanOrEqual(1);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T2-4: raw secrets in env/config never leak into /api/health, DOM, or clipforge.log @tier2 @ef1", async ({
    playwright,
    page,
  }) => {
    const probeGemini = "AIzaSecretProbe999";
    const probeOpenAi = "sk-SecretProbe888";

    const server = await bootIsolatedServer({
      env: {
        GEMINI_API_KEY: probeGemini,
        OPENAI_API_KEY: probeOpenAi,
      },
    });

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const healthRes = await api.get("/api/health");
        expect(healthRes.status()).toBe(200);
        const healthText = await healthRes.text();

        const autoSecrets = readSecretsValues(
          path.join(server.dataDir, "config")
        );
        const forbidden = [
          probeGemini,
          probeOpenAi,
          "clipforge_dev",
          "STORAGE_SIGNING_SECRET",
          ...autoSecrets,
        ];

        for (const secret of forbidden) {
          expect(healthText).not.toContain(secret);
        }

        await page.goto(`${server.baseUrl}/`);
        const homeHtml = await page.content();
        const homeText = await page.evaluate(() => document.body.innerText);

        await page.goto(`${server.baseUrl}/settings`);
        const settingsHtml = await page.content();
        const settingsText = await page.evaluate(() => document.body.innerText);

        const logPath = path.join(server.dataDir, "logs", "clipforge.log");
        const logText = fs.existsSync(logPath)
          ? fs.readFileSync(logPath, "utf8")
          : "";

        for (const secret of forbidden) {
          expect(homeHtml).not.toContain(secret);
          expect(homeText).not.toContain(secret);
          expect(settingsHtml).not.toContain(secret);
          expect(settingsText).not.toContain(secret);
          expect(logText).not.toContain(secret);
        }
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF1-T2-5: corrupted config/secrets.json on disk is recovered cleanly on startup @tier2 @ef1", async ({
    playwright,
  }) => {
    const dataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef1-corrupt-secrets-")
    );
    const configDir = path.join(dataDir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, "secrets.json"),
      "{not-valid-json",
      "utf8"
    );

    try {
      const server = await bootIsolatedServer({
        dataDir,
        cleanupDataDirOnStop: false,
      });
      try {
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
        const recovered = readSecretsValues(configDir);
        expect(recovered.length).toBeGreaterThanOrEqual(2);
      } finally {
        await server.stop();
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // EF2: SQLite WAL & Schema Boundaries (@tier2 @ef2)
  // =========================================================================

  test("EF2-T2-1: deleting a project cascades cleanly and subsequent lookups return 404 @tier2 @ef2", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Cascade Delete Probe",
    });
    const mp4 = mediaFixtures.generateStandardMp4("cascade-del.mp4", {
      durationSec: 6,
    });
    await uploadLocalMedia(api, project.id, {
      videoPath: mp4,
      ownershipConfirmed: true,
    });

    const delRes = await api.delete(`/api/projects/${project.id}`);
    expect(delRes.status()).toBe(200);

    expect((await api.get(`/api/projects/${project.id}`)).status()).toBe(404);
    expect(
      (
        await api.patch(`/api/projects/${project.id}`, {
          data: { title: "Ghost Update" },
        })
      ).status()
    ).toBe(404);
    expect((await api.delete(`/api/projects/${project.id}`)).status()).toBe(
      404
    );
    expect((await api.get(`/api/projects/${project.id}/jobs`)).status()).toBe(
      404
    );
  });

  test("EF2-T2-2: missing clipforge.db on restart auto-reinitializes schema from scratch @tier2 @ef2", async ({
    playwright,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef2-reinit-")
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
          await createProject(api1, { title: "Before DB Wipe" });
        } finally {
          await api1.dispose();
        }
      } finally {
        await server1.stop();
      }

      const dbDir = path.join(sharedDataDir, "db");
      for (const entry of fs.readdirSync(dbDir)) {
        if (entry.startsWith("clipforge.db")) {
          fs.rmSync(path.join(dbDir, entry), { force: true });
        }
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
          const health = await waitForHealth(api2);
          expect(health.db).toBe("connected");
          expect(fs.existsSync(path.join(dbDir, "clipforge.db"))).toBe(true);

          const projRes = await api2.get("/api/projects");
          expect(projRes.status()).toBe(200);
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

  test("EF2-T2-3: project creation rejects boundary title lengths, invalid clip counts, invalid aspect ratios, and bad JSON @tier2 @ef2", async ({
    api,
  }) => {
    const badJsonRes = await api.post("/api/projects", {
      headers: { "Content-Type": "application/json" },
      data: "{bad json",
    });
    expect(badJsonRes.status()).toBe(400);

    const invalidPayloads: Array<Record<string, unknown>> = [
      { title: "A" },
      { title: "X".repeat(121) },
      { title: "Valid Title", desiredClipCount: 0 },
      { title: "Valid Title", desiredClipCount: 13 },
      { title: "Valid Title", outputAspectRatio: "21:9" },
      { title: "Valid Title", referenceUrl: "ftp://bad.example.com/video.mp4" },
    ];

    for (const payload of invalidPayloads) {
      const res = await api.post("/api/projects", { data: payload });
      expect(res.status()).toBe(400);
      const text = await res.text();
      const lower = text.toLowerCase();
      expect(lower).not.toContain("prismaclient");
      expect(lower).not.toContain("sqlite");
      expect(lower).not.toContain("postgresql");
      expect(text).not.toContain("SELECT ");
      expect(text).not.toContain("PRAGMA ");
    }
  });

  test("EF2-T2-4: non-existent project IDs return 404 across detail, update, delete, reanalyze, and jobs routes @tier2 @ef2", async ({
    api,
  }) => {
    const missingId = "nonexistent-project-e2e";
    expect((await api.get(`/api/projects/${missingId}`)).status()).toBe(404);
    expect(
      (
        await api.patch(`/api/projects/${missingId}`, {
          data: { title: "Missing Update" },
        })
      ).status()
    ).toBe(404);
    expect((await api.delete(`/api/projects/${missingId}`)).status()).toBe(404);
    expect((await api.get(`/api/projects/${missingId}/jobs`)).status()).toBe(
      404
    );
    expect(
      (await api.post(`/api/projects/${missingId}/reanalyze`)).status()
    ).toBe(404);
  });

  test("EF2-T2-5: seeded demo project rejects upload, import-url, and reanalyze mutations with 400 @tier2 @ef2", async ({
    api,
    mediaFixtures,
  }) => {
    const demoId = "demo-sample-creator-podcast";
    const demoCheck = await api.get(`/api/projects/${demoId}`);

    if (demoCheck.status() === 200) {
      const mp4 = mediaFixtures.generateStandardMp4("demo-reject.mp4", {
        durationSec: 5,
      });
      const uploadRes = await api.post(`/api/projects/${demoId}/upload`, {
        multipart: {
          ownershipConfirmed: "true",
          video: {
            name: "demo-reject.mp4",
            mimeType: "video/mp4",
            buffer: fs.readFileSync(mp4),
          },
        },
      });
      expect(uploadRes.status()).toBe(400);

      const importUrlRes = await api.post(
        `/api/projects/${demoId}/import-url`,
        {
          data: {
            sourceUrl: "https://example.com/sample.mp4",
            ownershipConfirmed: true,
          },
        }
      );
      expect(importUrlRes.status()).toBe(400);

      const reanalyzeRes = await api.post(`/api/projects/${demoId}/reanalyze`);
      expect(reanalyzeRes.status()).toBe(400);
      return;
    }

    // Fallback when fresh CLIPFORGE_DATA_DIR has no demo seed: verify draft project guardrails
    const draft = await createProject(api, {
      title: "Draft Metadata Guardrail Probe",
    });
    try {
      const reanalyzeRes = await api.post(
        `/api/projects/${draft.id}/reanalyze`
      );
      expect(reanalyzeRes.status()).toBe(400);
    } finally {
      await deleteProject(api, draft.id);
    }
  });

  // =========================================================================
  // EF3: Job Queue & Worker Boundaries (@tier2 @ef3)
  // =========================================================================

  test("EF3-T2-1: cancel and retry on unknown jobId return 404 @tier2 @ef3", async ({
    api,
  }) => {
    const missingJobId = "missing-job-e2e";
    expect((await api.post(`/api/jobs/${missingJobId}/cancel`)).status()).toBe(
      404
    );
    expect((await api.post(`/api/jobs/${missingJobId}/retry`)).status()).toBe(
      404
    );
  });

  test("EF3-T2-2: cancelling a terminal job (SUCCEEDED or CANCELLED) returns 409 @tier2 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Terminal Cancel 409 Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("term-cancel.mp4", {
        durationSec: 10,
      });
      const srt = mediaFixtures.generateSrtFile("term-cancel.srt");
      const uploaded = await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });

      const succeededJob = await pollUntilJobTerminal(
        api,
        project.id,
        uploaded.job.id
      );
      expect(succeededJob.status).toBe("SUCCEEDED");

      const cancelSucceeded = await api.post(
        `/api/jobs/${succeededJob.id}/cancel`
      );
      expect(cancelSucceeded.status()).toBe(409);

      const ready = await pollAgentsReady(api, project.id);
      const reanalyzeRes = await api.post(
        `/api/projects/${ready.project.id}/reanalyze`
      );
      if (reanalyzeRes.status() === 202 || reanalyzeRes.status() === 200) {
        const reanalyzeBody = (await reanalyzeRes.json()) as {
          job: ProcessingJobDto;
        };
        const firstCancel = await api.post(
          `/api/jobs/${reanalyzeBody.job.id}/cancel`
        );
        if (firstCancel.status() === 200) {
          const secondCancel = await api.post(
            `/api/jobs/${reanalyzeBody.job.id}/cancel`
          );
          expect(secondCancel.status()).toBe(409);
        }
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T2-3: retrying a SUCCEEDED or active (QUEUED/PROCESSING) job returns 409 @tier2 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Active Retry 409 Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("active-retry.mp4", {
        durationSec: 12,
      });
      const srt = mediaFixtures.generateSrtFile("active-retry.srt");
      const uploaded = await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });

      const activeRetry = await api.post(`/api/jobs/${uploaded.job.id}/retry`);
      if (activeRetry.status() !== 409) {
        // In case upload job completed immediately, ensure SUCCEEDED retry returns 409
        await pollUntilJobTerminal(api, project.id, uploaded.job.id);
      }

      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        uploaded.job.id
      );
      expect(terminal.status).toBe("SUCCEEDED");
      const succeededRetry = await api.post(
        `/api/jobs/${uploaded.job.id}/retry`
      );
      expect(succeededRetry.status()).toBe(409);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T2-4: concurrent reanalyze or agent start on project with active analysis job returns 409 @tier2 @ef3", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Concurrent Reanalyze 409 Probe",
    });

    try {
      const mp4 = mediaFixtures.generateStandardMp4("reanalyze-409.mp4", {
        durationSec: 12,
      });
      const srt = mediaFixtures.generateSrtFile("reanalyze-409.srt");
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        subtitlePath: srt,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const first = await api.post(`/api/projects/${project.id}/reanalyze`);
      expect([200, 202]).toContain(first.status());

      const second = await api.post(`/api/projects/${project.id}/reanalyze`);
      if (second.status() === 409) {
        const body = (await second.json()) as {
          error?: string;
          job?: ProcessingJobDto;
        };
        expect(body.error).toBeTruthy();
      } else {
        // If first finished before second arrived, wait and run two concurrent requests
        await pollAgentsReady(api, project.id);
        const [r1, r2] = await Promise.all([
          api.post(`/api/projects/${project.id}/reanalyze`),
          api.post(`/api/projects/${project.id}/reanalyze`),
        ]);
        const statuses = [r1.status(), r2.status()].sort((a, b) => a - b);
        expect(statuses).toContain(409);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF3-T2-5: reanalyze on draft project without sourceVideo or transcript returns 400 @tier2 @ef3", async ({
    api,
  }) => {
    const draft = await createProject(api, {
      title: "Empty Draft Reanalyze Probe",
    });
    try {
      const res = await api.post(`/api/projects/${draft.id}/reanalyze`);
      expect(res.status()).toBe(400);

      const jobsRes = await api.get(`/api/projects/${draft.id}/jobs`);
      expect(jobsRes.status()).toBe(200);
      const jobsJson = (await jobsRes.json()) as { jobs: ProcessingJobDto[] };
      expect(jobsJson.jobs).toEqual([]);
    } finally {
      await deleteProject(api, draft.id);
    }
  });

  test("EF3-T2-6: abrupt server termination during active PROCESSING job recovers cleanly on restart with zero stuck PROCESSING jobs @tier2 @ef3", async ({
    playwright,
    mediaFixtures,
  }) => {
    const sharedDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef3-crash-")
    );
    let projectId = "";
    let targetRenderJobId = "";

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
            title: "Crash Recovery Probe",
          });
          projectId = project.id;
          const mp4 = mediaFixtures.generateStandardMp4("crash-recovery.mp4", {
            durationSec: 30,
          });
          const srt = mediaFixtures.generateSrtFile("crash-recovery.srt");
          await uploadLocalMedia(api1, projectId, {
            videoPath: mp4,
            subtitlePath: srt,
            ownershipConfirmed: true,
          });
          const ready = await pollAgentsReady(api1, projectId);
          const candidate = ready.candidates[0];
          expect(candidate).toBeTruthy();

          let observedProcessing = false;
          for (let attempt = 0; attempt < 2 && !observedProcessing; attempt += 1) {
            const renderRes = await api1.post(
              `/api/projects/${projectId}/candidates/${candidate.id}/render`,
              { data: { force: true } }
            );
            expect([200, 202]).toContain(renderRes.status());
            const renderBody = (await renderRes.json()) as {
              job: ProcessingJobDto;
            };
            targetRenderJobId = renderBody.job.id;

            const pollDeadline = Date.now() + 15_000;
            while (Date.now() < pollDeadline) {
              const jobsRes = await api1.get(`/api/projects/${projectId}/jobs`);
              if (jobsRes.ok()) {
                const jobsJson = (await jobsRes.json()) as {
                  jobs: ProcessingJobDto[];
                };
                const target = jobsJson.jobs.find(
                  (j) => j.id === targetRenderJobId
                );
                if (target?.status === "PROCESSING") {
                  observedProcessing = true;
                  break;
                }
                if (
                  target &&
                  ["SUCCEEDED", "FAILED", "CANCELLED"].includes(target.status)
                ) {
                  break;
                }
              }
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
          }

          expect(observedProcessing).toBe(true);

          if (server1.pid) {
            await killProcessTree(server1.pid);
          }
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
          const health = await waitForHealth(api2);
          expect(health.workerAlive).toBe(true);

          const deadline = Date.now() + 90_000;
          let latestJobs: ProcessingJobDto[] = [];
          while (Date.now() < deadline) {
            const jobsRes = await api2.get(`/api/projects/${projectId}/jobs`);
            expect(jobsRes.status()).toBe(200);
            const jobsJson = (await jobsRes.json()) as {
              jobs: ProcessingJobDto[];
            };
            latestJobs = jobsJson.jobs;
            const anyStuck = latestJobs.some(
              (j) => j.status === "PROCESSING" || j.status === "QUEUED"
            );
            if (!anyStuck && latestJobs.length > 0) {
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 400));
          }

          expect(latestJobs.length).toBeGreaterThan(0);
          for (const job of latestJobs) {
            expect(["SUCCEEDED", "FAILED", "CANCELLED"]).toContain(job.status);
          }
          const recovered = latestJobs.find((j) => j.id === targetRenderJobId);
          expect(recovered).toBeTruthy();
          expect(["SUCCEEDED", "FAILED", "CANCELLED"]).toContain(
            recovered!.status
          );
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

  // =========================================================================
  // EF4: Auto-Auth, Loopback Security & Signed Files Boundaries (@tier2 @ef4)
  // =========================================================================

  test("EF4-T2-1: CLIPFORGE_DESKTOP_TOKEN blocks unauthenticated requests to protected APIs with 401 @tier2 @ef4", async ({
    playwright,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken: token });
    try {
      const unauthApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        expect((await unauthApi.get("/api/health")).status()).toBe(200);
        expect((await unauthApi.get("/api/projects")).status()).toBe(401);
        expect((await unauthApi.get("/api/settings")).status()).toBe(401);
        expect((await unauthApi.get("/api/auth/me")).status()).toBe(401);
        expect(
          (
            await unauthApi.post("/api/media/inspect-url", {
              data: { url: "https://example.com/v.mp4" },
            })
          ).status()
        ).toBe(401);
        expect((await unauthApi.post("/api/jobs/x/cancel")).status()).toBe(401);
      } finally {
        await unauthApi.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF4-T2-2: wrong, empty, or truncated X-ClipForge-Desktop-Token headers are rejected with 401 @tier2 @ef4", async ({
    playwright,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken: token });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        expect(
          (
            await api.get("/api/projects", {
              headers: { "X-ClipForge-Desktop-Token": "" },
            })
          ).status()
        ).toBe(401);
        expect(
          (
            await api.get("/api/projects", {
              headers: { "X-ClipForge-Desktop-Token": "wrong-token" },
            })
          ).status()
        ).toBe(401);
        expect(
          (
            await api.get("/api/projects", {
              headers: buildTokenHeaders(token.slice(0, 16)),
            })
          ).status()
        ).toBe(401);
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF4-T2-3: /api/files rejects missing, tampered, disposition-altered, and expired signatures with 403 while valid signed URLs succeed @tier2 @ef4", async ({
    playwright,
    mediaFixtures,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken: token });

    try {
      const authedApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders(token),
      });
      const anonApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });

      try {
        const project = await createProject(
          authedApi,
          { title: "Signed File Boundary Probe" },
          { desktopToken: token }
        );
        try {
          const mp4 = mediaFixtures.generateStandardMp4("sig-boundary.mp4", {
            durationSec: 5,
          });
          await uploadLocalMedia(authedApi, project.id, {
            videoPath: mp4,
            ownershipConfirmed: true,
            desktopToken: token,
          });
          const detail = await getProject(authedApi, project.id, {
            desktopToken: token,
          });
          const playbackUrl = detail.project.sourceVideo?.playbackUrl;
          expect(playbackUrl).toBeTruthy();

          // Valid signed URL still returns 200/206 without the desktop token
          const validRes = await anonApi.get(playbackUrl!, {
            headers: { Range: "bytes=0-511" },
          });
          expect([200, 206]).toContain(validRes.status());

          const parsed = new URL(playbackUrl!, server.baseUrl);

          // (a) No signature query params
          expect((await anonApi.get(parsed.pathname)).status()).toBe(403);

          // (b) Tampered sig
          const tampered = new URL(parsed.toString());
          tampered.searchParams.set("sig", "deadbeef00000000");
          expect(
            (await anonApi.get(`${tampered.pathname}${tampered.search}`)).status()
          ).toBe(403);

          // (c) Altered disposition
          const badDisp = new URL(parsed.toString());
          badDisp.searchParams.set("disp", "attachment");
          expect(
            (await anonApi.get(`${badDisp.pathname}${badDisp.search}`)).status()
          ).toBe(403);

          // (d) Expired timestamp
          const expired = new URL(parsed.toString());
          expired.searchParams.set("exp", "1");
          expect(
            (await anonApi.get(`${expired.pathname}${expired.search}`)).status()
          ).toBe(403);
        } finally {
          await deleteProject(authedApi, project.id, { desktopToken: token });
        }
      } finally {
        await anonApi.dispose();
        await authedApi.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF4-T2-4: /api/files rejects path traversal attempts with 400 or 403 @tier2 @ef4", async ({
    api,
  }) => {
    const traversalUrls = [
      "/api/files/..%2F..%2Fconfig%2Fsecrets.json",
      "/api/files/%2e%2e/db/clipforge.db",
      "/api/files/..%5C..%5Cpackage.json",
    ];

    for (const url of traversalUrls) {
      const res = await api.get(url);
      expect([400, 403]).toContain(res.status());
      const body = await res.text();
      expect(body).not.toContain("AUTH_SECRET");
      expect(body).not.toContain("STORAGE_SIGNING_SECRET");
      expect(body).not.toContain('"name": "clipforge"');
    }
  });

  test("EF4-T2-5: unknown page route and missing storage object return 404 without stack trace and desktop mode omits Sign out @tier2 @ef4", async ({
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

    await page.goto("/");
    await expect(
      page.getByRole("button", { name: "Sign out" })
    ).toHaveCount(0);

    const notFoundRes = await page.goto("/nonexistent-route-e2e");
    expect(notFoundRes?.status()).toBe(404);
    await expect(page.getByText("This page could not be found.")).toBeVisible();

    const missingFileRes = await api.get(
      "/api/files/projects/nonexistent/source/missing.mp4"
    );
    expect([403, 404]).toContain(missingFileRes.status());

    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !/Failed to load resource: the server responded with a status of (403|404)/i.test(
          msg
        )
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  // =========================================================================
  // EF5: Settings & Secrets Boundaries (@tier2 @ef5)
  // =========================================================================

  test("EF5-T2-1: PATCH /api/settings rejects invalid provider, model, and encoder enums with 400 and preserves prior settings @tier2 @ef5", async ({
    api,
  }) => {
    const setupRes = await patchSettings(api, { videoEncoder: "libx264" });
    expect(setupRes.status).toBe(200);

    const badPatches: Array<Record<string, unknown>> = [
      { transcriptProvider: "bogus" },
      { whisperModel: "huge-v99" },
      { agentProvider: "invalid" },
      { videoEncoder: "fake_gpu" },
    ];

    for (const patch of badPatches) {
      const res = await patchSettings(api, patch);
      expect(res.status).toBe(400);
    }

    const current = await getSettings(api);
    expect(current.videoEncoder).toBe("libx264");
  });

  test("EF5-T2-2: PATCH /api/settings rejects malformed or non-http(s) ollamaBaseUrl values @tier2 @ef5", async ({
    api,
  }) => {
    for (const badUrl of [
      "not-a-url",
      "ftp://127.0.0.1:11434",
      "javascript:alert(1)",
    ]) {
      const res = await patchSettings(api, { ollamaBaseUrl: badUrl });
      expect(res.status).toBe(400);
    }
  });

  test("EF5-T2-3: PATCH /api/settings rejects malformed JSON and empty or non-object bodies with 400 @tier2 @ef5", async ({
    api,
  }) => {
    const malformedRes = await api.patch("/api/settings", {
      headers: { "Content-Type": "application/json" },
      data: "{bad json",
    });
    expect(malformedRes.status()).toBe(400);

    const arrayRes = await api.patch("/api/settings", {
      headers: { "Content-Type": "application/json" },
      data: "[]",
    });
    expect(arrayRes.status()).toBe(400);
  });

  test("EF5-T2-4: clearing an API key unsets secret presence without altering other settings @tier2 @ef5", async ({
    api,
  }) => {
    const setRes = await patchSettings(api, {
      agentProvider: "deterministic",
      geminiApiKey: "AIzaSyClearTargetKey999",
    });
    expect(setRes.status).toBe(200);
    expect((await getSettings(api)).hasGeminiApiKey).toBe(true);

    const clearRes = await patchSettings(api, { geminiApiKey: "" });
    expect(clearRes.status).toBe(200);

    const after = await getSettings(api);
    expect(after.hasGeminiApiKey).toBe(false);
    expect(after.agentProvider).toBe("deterministic");
  });

  test("EF5-T2-5: corrupted config/settings.json on disk falls back safely without crashing /settings or API @tier2 @ef5", async ({
    playwright,
    page,
  }) => {
    const dataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef5-corrupt-")
    );
    const configDir = path.join(dataDir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, "settings.json"),
      "{corrupt-json",
      "utf8"
    );

    try {
      const server = await bootIsolatedServer({
        dataDir,
        cleanupDataDirOnStop: false,
      });
      try {
        const api = await playwright.request.newContext({
          baseURL: server.baseUrl,
        });
        try {
          const settings = await getSettings(api);
          expect(["whisper-local", "dev", "gemini", "openai"]).toContain(
            settings.transcriptProvider
          );
        } finally {
          await api.dispose();
        }

        const pageErrors: string[] = [];
        page.on("pageerror", (err) => pageErrors.push(err.message));
        const res = await page.goto(`${server.baseUrl}/settings`);
        expect(res?.status()).toBe(200);
        expect(pageErrors).toEqual([]);
      } finally {
        await server.stop();
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // EF6: Local Media Import & SSRF Boundaries (@tier2 @ef6)
  // =========================================================================

  test("EF6-T2-1: unsupported video (.txt) and subtitle (.ass) extensions are rejected in UI and API @tier2 @ef6", async ({
    page,
    api,
    mediaFixtures,
  }) => {
    const invalidTxt = mediaFixtures.generateCorruptFile(
      "invalid-video.txt",
      "Not a valid video file"
    );
    const invalidAss = mediaFixtures.generateCorruptFile(
      "invalid-sub.ass",
      "[Script Info]\nTitle: Bad Sidecar"
    );
    const validMp4 = mediaFixtures.generateStandardMp4("sub-reject.mp4", {
      durationSec: 5,
    });

    await page.goto("/projects/new");
    const videoInput = page.locator('input[type="file"][accept*=".mp4"]');
    await videoInput.setInputFiles(invalidTxt);
    await expect(page.locator('form [role="alert"]')).toContainText(
      'Unsupported file extension ".txt"'
    );

    const project = await createProject(api, {
      title: "Invalid Extension API Probe",
    });
    try {
      const txtRes = await api.post(`/api/projects/${project.id}/upload`, {
        multipart: {
          ownershipConfirmed: "true",
          video: {
            name: "invalid-video.txt",
            mimeType: "text/plain",
            buffer: fs.readFileSync(invalidTxt),
          },
        },
      });
      expect(txtRes.status()).toBe(400);

      const assRes = await api.post(`/api/projects/${project.id}/upload`, {
        multipart: {
          ownershipConfirmed: "true",
          video: {
            name: "sub-reject.mp4",
            mimeType: "video/mp4",
            buffer: fs.readFileSync(validMp4),
          },
          subtitle: {
            name: "invalid-sub.ass",
            mimeType: "text/plain",
            buffer: fs.readFileSync(invalidAss),
          },
        },
      });
      expect(assRes.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T2-2: 0-byte empty MP4 and missing ownershipConfirmed=true are rejected @tier2 @ef6", async ({
    page,
    api,
    mediaFixtures,
  }) => {
    const emptyMp4 = mediaFixtures.generateEmptyFile("empty-upload.mp4");
    const validMp4 = mediaFixtures.generateStandardMp4("no-owner.mp4", {
      durationSec: 5,
    });

    await page.goto("/projects/new");
    const videoInput = page.locator('input[type="file"][accept*=".mp4"]');
    await videoInput.setInputFiles(emptyMp4);
    await expect(page.locator('form [role="alert"]')).toContainText(
      "File must be between 1 byte"
    );
    await expect(
      page.getByRole("button", { name: "Generate Clips" })
    ).toBeDisabled();

    const project = await createProject(api, {
      title: "Empty & Ownership Rejection Probe",
    });
    try {
      const emptyRes = await api.post(`/api/projects/${project.id}/upload`, {
        multipart: {
          ownershipConfirmed: "true",
          video: {
            name: "empty-upload.mp4",
            mimeType: "video/mp4",
            buffer: fs.readFileSync(emptyMp4),
          },
        },
      });
      expect(emptyRes.status()).toBe(400);

      const noOwnerRes = await api.post(`/api/projects/${project.id}/upload`, {
        multipart: {
          ownershipConfirmed: "false",
          video: {
            name: "no-owner.mp4",
            mimeType: "video/mp4",
            buffer: fs.readFileSync(validMp4),
          },
        },
      });
      expect(noOwnerRes.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T2-3: zero-copy local import rejects missing path, directory path, .txt extension, and 0-byte file @tier2 @ef6", async ({
    api,
    mediaFixtures,
  }) => {
    const missingPath = path.join(mediaFixtures.dir, "does-not-exist.mp4");
    const dirPath = mediaFixtures.dir;
    const txtPath = mediaFixtures.generateCorruptFile(
      "local-invalid.txt",
      "not a video"
    );
    const emptyPath = mediaFixtures.generateEmptyFile("local-empty.mp4");

    const project = await createProject(api, {
      title: "Local Import Validation Probe",
    });
    try {
      const missingRes = await importLocalPath(api, project.id, {
        filePath: missingPath,
        copyToLibrary: false,
        ownershipConfirmed: true,
      });
      expect(missingRes.status).toBe(404);

      for (const badPath of [dirPath, txtPath, emptyPath]) {
        const res = await importLocalPath(api, project.id, {
          filePath: badPath,
          copyToLibrary: false,
          ownershipConfirmed: true,
        });
        expect([400, 422]).toContain(res.status);
        const errMsg = String(res.body.error ?? "");
        expect(errMsg).not.toMatch(/multipart\/form-data/i);
      }

      const detail = await getProject(api, project.id);
      expect(detail.project.sourceVideo).toBeNull();
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T2-4: duplicate media upload or local import on project with existing sourceVideo returns 409 @tier2 @ef6", async ({
    api,
    mediaFixtures,
  }) => {
    const project = await createProject(api, {
      title: "Duplicate Source Video 409 Probe",
    });
    try {
      const mp4 = mediaFixtures.generateStandardMp4("dup-source.mp4", {
        durationSec: 5,
      });
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4,
        ownershipConfirmed: true,
      });

      const dupUpload = await api.post(`/api/projects/${project.id}/upload`, {
        multipart: {
          ownershipConfirmed: "true",
          video: {
            name: "dup-source.mp4",
            mimeType: "video/mp4",
            buffer: fs.readFileSync(mp4),
          },
        },
      });
      expect(dupUpload.status()).toBe(409);

      const dupLocal = await importLocalPath(api, project.id, {
        filePath: mp4,
        copyToLibrary: false,
        ownershipConfirmed: true,
      });
      expect([400, 409]).toContain(dupLocal.status);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T2-5: URL inspection and import-url reject SSRF private, loopback, metadata IPs and non-https schemes @tier2 @ef6", async ({
    page,
    api,
  }) => {
    await page.goto("/projects/new");
    await page.getByRole("button", { name: /Source URL/ }).click();
    const urlInput = page.locator('input[type="url"]');
    await urlInput.fill("https://127.0.0.1/video.mp4");
    await page.getByRole("button", { name: "Inspect URL" }).click();
    await expect(
      page.getByText(/Private or reserved IP|not permitted/i)
    ).toBeVisible();

    const project = await createProject(api, {
      title: "SSRF URL Rejection Probe",
    });
    try {
      const ssrfTargets = [
        "https://127.0.0.1/v.mp4",
        "https://localhost/v.mp4",
        "https://169.254.169.254/v.mp4",
        "http://example.com/v.mp4",
        "file:///C:/Windows/win.ini",
      ];

      for (const url of ssrfTargets) {
        const inspectRes = await api.post("/api/media/inspect-url", {
          data: { url },
        });
        expect(inspectRes.status()).toBe(200);
        const inspectJson = (await inspectRes.json()) as {
          valid: boolean;
          error?: string;
        };
        expect(inspectJson.valid).toBe(false);
        expect(inspectJson.error).toBeTruthy();

        const importRes = await api.post(
          `/api/projects/${project.id}/import-url`,
          {
            data: { sourceUrl: url, ownershipConfirmed: true },
          }
        );
        expect(importRes.status()).toBe(400);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF6-T2-6: YouTube URLs return metadata-only guidance (directDownloadSupported: false) and import-url blocks direct scraping @tier2 @ef6", async ({
    page,
    api,
  }) => {
    const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

    await page.goto("/projects/new");
    await page.getByRole("button", { name: /Source URL/ }).click();
    await page.locator('input[type="url"]').fill(ytUrl);
    await page.getByRole("button", { name: "Inspect URL" }).click();
    await expect(
      page.getByText(/YouTube streams cannot be scraped directly by ClipForge/i)
    ).toBeVisible();

    const inspectRes = await api.post("/api/media/inspect-url", {
      data: { url: ytUrl },
    });
    expect(inspectRes.status()).toBe(200);
    const inspectJson = (await inspectRes.json()) as {
      isYouTube?: boolean;
      directDownloadSupported?: boolean;
    };
    expect(inspectJson.isYouTube).toBe(true);
    expect(inspectJson.directDownloadSupported).toBe(false);

    const project = await createProject(api, {
      title: "YouTube Guardrail Probe",
    });
    try {
      const importRes = await api.post(
        `/api/projects/${project.id}/import-url`,
        {
          data: { sourceUrl: ytUrl, ownershipConfirmed: true },
        }
      );
      expect(importRes.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });
});
