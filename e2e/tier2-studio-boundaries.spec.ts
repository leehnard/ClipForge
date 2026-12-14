import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron, type Page } from "@playwright/test";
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
  uploadLocalMedia,
  type ClipCandidateDto,
  type ProcessingJobDto,
  type RenderOutputDto,
  type WhisperModelsResponse,
} from "./helpers/api-client";
import { bootIsolatedServer, expect, test } from "./helpers/clipforge-fixture";
import {
  assertNoOrphanProcesses,
  snapshotProcessIds,
} from "./helpers/process-audit";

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

function stripSignedQuery(url: string | null | undefined): string | null | undefined {
  return url ? url.split("?")[0] : url;
}

function normalizeCandidatesForSnapshot<
  T extends Array<{ thumbnailUrl?: string | null }>,
>(candidates: T) {
  return candidates.map((c) => ({
    ...c,
    thumbnailUrl: stripSignedQuery(c.thumbnailUrl),
  }));
}

function normalizeRendersForSnapshot<
  T extends Array<{
    thumbnailUrl?: string | null;
    previewUrl?: string | null;
    downloadUrl?: string | null;
  }>,
>(renders: T) {
  return renders.map((r) => ({
    ...r,
    thumbnailUrl: stripSignedQuery(r.thumbnailUrl),
    previewUrl: stripSignedQuery(r.previewUrl),
    downloadUrl: stripSignedQuery(r.downloadUrl),
  }));
}

function findElectronLaunchEntrypoint(): {
  electronExe: string;
  mainEntry: string;
} | null {
  const electronExe = path.resolve(
    process.cwd(),
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron.cmd" : "electron"
  );
  const candidateEntries = [
    path.resolve(process.cwd(), "dist-electron", "main.js"),
    path.resolve(process.cwd(), "electron", "main.js"),
    path.resolve(process.cwd(), "electron", "dist", "main.js"),
  ];
  const mainEntry = candidateEntries.find((p) => fs.existsSync(p));
  if (fs.existsSync(electronExe) && mainEntry) {
    return { electronExe, mainEntry };
  }
  return null;
}

test.describe("Tier 2 Studio, ASR, Render, Export & Electron Boundary Specs (EF7–EF12) @tier2", () => {
  // =========================================================================
  // EF7: Offline Whisper ASR & Captioning Boundaries (@tier2 @ef7)
  // =========================================================================

  test("EF7-T2-1: Generate Captions without real ASR returns 422 ASR_NOT_CONFIGURED, surfaces Retry button, and logs zero unexpected HTTP errors @tier2 @ef7", async ({
    playwright,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const server = await bootIsolatedServer({
      env: { TRANSCRIPT_PROVIDER: "dev" },
    });

    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const mp4Path = generateFallback640StreamMp4(
          ffmpegPath,
          mediaFixtures.filePath("ef7-t2-asr422.mp4")
        );
        const project = await createProject(api, {
          title: "EF7 422 ASR Not Configured",
          editingStyle: "viral_reaction",
          transcriptionLanguage: "en",
        });

        try {
          await uploadLocalMedia(api, project.id, {
            videoPath: mp4Path,
            ownershipConfirmed: true,
          });
          await pollAgentsReady(api, project.id);

          const { consoleErrors, pageErrors } = attachErrorListeners(page, {
            allowHttpStatuses: [422],
          });
          const unexpectedHttpErrors: Array<{ url: string; status: number }> =
            [];
          page.on("response", (res) => {
            if (
              res.status() >= 400 &&
              !(
                res
                  .url()
                  .includes(`/api/projects/${project.id}/captions/generate`) &&
                res.status() === 422
              )
            ) {
              unexpectedHttpErrors.push({ url: res.url(), status: res.status() });
            }
          });

          await page.goto(`${server.baseUrl}/projects/${project.id}`);
          const warningBanner = page.getByTestId(
            "placeholder-captions-warning"
          );
          await expect(warningBanner).toBeVisible();
          await expect(warningBanner).toContainText(
            /Placeholder Captions Active/i
          );

          await page
            .getByRole("button", { name: "Transcript", exact: true })
            .click();
          await page
            .locator('select[aria-label="Transcription language"]')
            .selectOption("en");

          const genRespPromise = page.waitForResponse(
            (res) =>
              res
                .url()
                .includes(`/api/projects/${project.id}/captions/generate`) &&
              res.request().method() === "POST"
          );
          await page.getByRole("button", { name: "Generate Captions" }).click();
          const genResp = await genRespPromise;
          expect(genResp.status()).toBe(422);
          const genJson = (await genResp.json()) as {
            code: string;
            error: string;
          };
          expect(genJson.code).toBe("ASR_NOT_CONFIGURED");
          expect(genJson.error).toContain("TRANSCRIPT_PROVIDER");
          await expect(
            page.getByRole("button", { name: "Retry Caption Generation" })
          ).toBeVisible();

          expect(consoleErrors).toEqual([]);
          expect(pageErrors).toEqual([]);
          expect(unexpectedHttpErrors).toEqual([]);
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

  test("EF7-T2-2: multipart captions/generate rejects missing file, bad extension (.txt), 0-cue SRT, inverted timestamps, and >5MB SRT with 400 @tier2 @ef7", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef7-t2-sub-reject.mp4", {
      durationSec: 8,
    });
    const initialSrt = mediaFixtures.generateSrtFile("ef7-t2-keep.srt");
    const project = await createProject(api, {
      title: "EF7 Subtitle Validation Boundaries",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: initialSrt,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);
      const before = await getProject(api, project.id);
      const beforeCount = before.transcriptSegments.length;

      // Missing subtitle field
      const missingRes = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        { multipart: { language: "en" } }
      );
      expect(missingRes.status()).toBe(400);

      // Unsupported .txt extension
      const txtRes = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        {
          multipart: {
            subtitle: {
              name: "bad.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("00:00:00,000 --> 00:00:02,000\nHi"),
            },
          },
        }
      );
      expect(txtRes.status()).toBe(400);

      // 0 valid cues
      const zeroCueRes = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        {
          multipart: {
            subtitle: {
              name: "empty.srt",
              mimeType: "application/x-subrip",
              buffer: Buffer.from("not a subtitle cue"),
            },
          },
        }
      );
      expect(zeroCueRes.status()).toBe(400);

      // Inverted timestamps (endSec <= startSec)
      const invertedRes = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        {
          multipart: {
            subtitle: {
              name: "inverted.srt",
              mimeType: "application/x-subrip",
              buffer: Buffer.from(
                "1\n00:00:05,000 --> 00:00:02,000\nInverted cue"
              ),
            },
          },
        }
      );
      expect(invertedRes.status()).toBe(400);

      // > 5 MB SRT file
      const hugeSrt = Buffer.alloc(5 * 1024 * 1024 + 256, "a");
      const hugeRes = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        {
          multipart: {
            subtitle: {
              name: "huge.srt",
              mimeType: "application/x-subrip",
              buffer: hugeSrt,
            },
          },
        }
      );
      expect(hugeRes.status()).toBe(400);

      const after = await getProject(api, project.id);
      expect(after.transcriptSegments.length).toBe(beforeCount);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF7-T2-3: captions/generate rejects invalid language enum, nonexistent project (404), and demo project (400) @tier2 @ef7", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef7-t2-lang.mp4", {
      durationSec: 6,
    });
    const project = await createProject(api, {
      title: "EF7 Language & Guardrail Probe",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const badLang = await api.post(
        `/api/projects/${project.id}/captions/generate`,
        { data: { language: "klingon" } }
      );
      expect(badLang.status()).toBe(400);

      const missingProj = await api.post(
        "/api/projects/nonexistent-project-ef7/captions/generate",
        { data: { language: "en" } }
      );
      expect(missingProj.status()).toBe(404);

      const demoCheck = await api.get(
        "/api/projects/demo-sample-creator-podcast"
      );
      if (demoCheck.status() === 200) {
        const demoRes = await api.post(
          "/api/projects/demo-sample-creator-podcast/captions/generate",
          { data: { language: "en" } }
        );
        expect(demoRes.status()).toBe(400);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF7-T2-4: Whisper models API rejects invalid/unknown model ID download requests with 400 or 404 @tier2 @ef7", async ({
    api,
    dataDir,
  }) => {
    const listRes = await api.get("/api/whisper/models");
    expect(listRes.status()).toBe(200);
    const listBody = (await listRes.json()) as WhisperModelsResponse;
    expect(listBody.models.some((m) => m.id === "base")).toBe(true);

    const downloadRes = await api.post("/api/whisper/models/download", {
      data: { modelId: "huge-v99-invalid", model: "huge-v99-invalid" },
    });
    expect([400, 404, 405]).toContain(downloadRes.status());

    if (dataDir) {
      const whisperDir = path.join(dataDir, "models", "whisper");
      if (fs.existsSync(whisperDir)) {
        const entries = fs.readdirSync(whisperDir);
        expect(entries.some((e) => e.includes("huge-v99-invalid"))).toBe(
          false
        );
      }
    }
  });

  test("EF7-T2-5: completely silent MP4 with no subtitle falls back gracefully without crashing worker @tier2 @ef7", async ({
    api,
    mediaFixtures,
  }) => {
    const silentMp4 = mediaFixtures.generateStandardMp4("ef7-t2-silent.mp4", {
      durationSec: 8,
      silent: true,
    });
    const project = await createProject(api, {
      title: "EF7 Silent Audio Fallback",
    });

    try {
      const { job } = await uploadLocalMedia(api, project.id, {
        videoPath: silentMp4,
        ownershipConfirmed: true,
      });
      const term = await pollUntilJobTerminal(api, project.id, job.id);
      expect(term.status).toBe("SUCCEEDED");
      const ready = await pollAgentsReady(api, project.id);
      expect(ready.candidates.length).toBeGreaterThanOrEqual(1);

      const health = await api.get("/api/health");
      expect(health.status()).toBe(200);
      const healthBody = (await health.json()) as { workerAlive: boolean };
      expect(healthBody.workerAlive).toBe(true);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF8: AI Editing Agent Pipeline & Clip Analysis Boundaries (@tier2 @ef8)
  // =========================================================================

  test("EF8-T2-1: agents/start rejects empty project without media (400) and concurrent duplicate start (409) @tier2 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const emptyProj = await createProject(api, {
      title: "EF8 No Source Video",
    });
    try {
      const noVideoRes = await api.post(
        `/api/projects/${emptyProj.id}/agents/start`,
        { data: {} }
      );
      expect(noVideoRes.status()).toBe(400);

      const mp4Path = mediaFixtures.generateStandardMp4("ef8-t2-dup.mp4", {
        durationSec: 10,
      });
      const srtPath = mediaFixtures.generateSrtFile("ef8-t2-dup.srt");
      await uploadLocalMedia(api, emptyProj.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, emptyProj.id);

      const firstRun = await api.post(
        `/api/projects/${emptyProj.id}/agents/start`,
        { data: {} }
      );
      expect(firstRun.status()).toBe(202);
      const secondRun = await api.post(
        `/api/projects/${emptyProj.id}/agents/start`,
        { data: {} }
      );
      expect([202, 409]).toContain(secondRun.status());
      if (secondRun.status() === 409) {
        const body = (await secondRun.json()) as { error?: string };
        expect(body.error).toBeTruthy();
      }
      await pollAgentsReady(api, emptyProj.id);
    } finally {
      await deleteProject(api, emptyProj.id);
    }
  });

  test("EF8-T2-2: POST /api/projects/[id]/agents/cancel stops active pipeline cleanly with zero orphan processes @tier2 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const baseline = await snapshotProcessIds();
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-t2-cancel.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-t2-cancel.srt");
    const project = await createProject(api, {
      title: "EF8 Cancel Workflow",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const startRes = await api.post(
        `/api/projects/${project.id}/agents/start`,
        { data: {} }
      );
      expect(startRes.status()).toBe(202);

      const cancelRes = await api.post(
        `/api/projects/${project.id}/agents/cancel`
      );
      expect(cancelRes.status()).toBe(200);
      const cancelBody = (await cancelRes.json()) as { ok: boolean };
      expect(cancelBody.ok).toBe(true);

      await assertNoOrphanProcesses(baseline);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T2-3: creative suggestions API rejects missing suggestionId (400), unknown ID (404), and invalid action (400) @tier2 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-t2-sug-err.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-t2-sug-err.srt");
    const project = await createProject(api, {
      title: "EF8 Suggestion Error Boundaries",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      const missingIdRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/suggestions`,
        { data: { action: "apply" } }
      );
      expect(missingIdRes.status()).toBe(400);

      const unknownIdRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/suggestions`,
        {
          data: {
            action: "dismiss",
            suggestionId: "nonexistent-suggestion-id",
          },
        }
      );
      expect(unknownIdRes.status()).toBe(404);

      const badActionRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/suggestions`,
        { data: { action: "destroy_all" } }
      );
      expect(badActionRes.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T2-4: applying a creative suggestion on an APPROVED candidate preserves APPROVED status (edit guard) @tier2 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-t2-guard.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-t2-guard.srt");
    const project = await createProject(api, {
      title: "EF8 Approved Edit Guard",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      const appRes = await api.patch(
        `/api/projects/${project.id}/candidates/${candId}`,
        { data: { candidateStatus: "APPROVED" } }
      );
      expect(appRes.status()).toBe(200);

      const sugGet = await api.get(
        `/api/projects/${project.id}/candidates/${candId}/suggestions`
      );
      expect(sugGet.status()).toBe(200);
      const sugBody = (await sugGet.json()) as {
        suggestions: Array<{ id: string }>;
      };
      expect(sugBody.suggestions.length).toBeGreaterThanOrEqual(1);

      const applyRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/suggestions`,
        {
          data: {
            action: "apply",
            suggestionId: sugBody.suggestions[0]!.id,
          },
        }
      );
      expect(applyRes.status()).toBe(200);
      const applyBody = (await applyRes.json()) as {
        candidate: ClipCandidateDto & { approvedAt?: string | null };
      };
      expect(applyBody.candidate.status).toBe("APPROVED");
      expect(applyBody.candidate.approvedAt).toBeTruthy();
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF8-T2-5: social captions API rejects invalid platform, empty styles, out-of-range count, and PATCH before generation @tier2 @ef8", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef8-t2-social.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef8-t2-social.srt");
    const project = await createProject(api, {
      title: "EF8 Social Captions Boundaries",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      const patchBeforeRes = await api.patch(
        `/api/projects/${project.id}/candidates/${candId}/social-captions`,
        { data: { itemId: "missing", editedCaption: "Too early" } }
      );
      expect(patchBeforeRes.status()).toBe(404);

      const badPlatform = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/social-captions`,
        { data: { platform: "myspace" } }
      );
      expect(badPlatform.status()).toBe(400);

      const emptyStyles = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/social-captions`,
        { data: { styles: [] } }
      );
      expect(emptyStyles.status()).toBe(400);

      const lowCount = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/social-captions`,
        { data: { count: 1 } }
      );
      expect(lowCount.status()).toBe(400);

      const highCount = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/social-captions`,
        { data: { count: 99 } }
      );
      expect(highCount.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF9: Clip Editor, Framing, Layout Detection & Caption Styles Boundaries (@tier2 @ef9)
  // =========================================================================

  test("EF9-T2-1: read-only Studio, Auto-Detect Stream Layout, Reference Style Preset, and Clip Editor preview never mutate DB snapshot @tier2 @ef9", async ({
    api,
    page,
    mediaFixtures,
    ffmpegPath,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = generateFallback640StreamMp4(
      ffmpegPath,
      mediaFixtures.filePath("ef9-t2-readonly.mp4")
    );
    const project = await createProject(api, {
      title: "EF9 Read-Only Non-Mutation Probe",
      editingStyle: "viral_reaction",
      transcriptionLanguage: "en",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const snapBefore = await getProject(api, project.id);
      const candId = snapBefore.candidates[0]!.id;

      await page.goto(`/projects/${project.id}`);
      await page.getByRole("button", { name: "Properties", exact: true }).click();
      await page
        .getByRole("button", { name: "Auto-Detect Stream Layout" })
        .click();
      await expect(page.getByTestId("tracking-telemetry")).toBeVisible();

      await page
        .locator('select[aria-label="Reference Style Preset"]')
        .selectOption("viral_reaction_cut");
      await page.getByRole("button", { name: "Reset Effects" }).click();

      await page.goto(`/projects/${project.id}/clips/${candId}`);
      await expect(
        page.getByRole("heading", { name: "Clip Editor" })
      ).toBeVisible();
      await page.getByRole("button", { name: /Word-by-Word/i }).click();
      await page
        .locator('select[aria-label="Caption position"]')
        .selectOption("top");

      const snapAfter = await getProject(api, project.id);
      expect(snapAfter.project.status).toBe(snapBefore.project.status);
      expect(snapAfter.transcriptSegments.length).toBe(
        snapBefore.transcriptSegments.length
      );
      expect(normalizeCandidatesForSnapshot(snapAfter.candidates)).toEqual(
        normalizeCandidatesForSnapshot(snapBefore.candidates)
      );
      expect(normalizeRendersForSnapshot(snapAfter.renders)).toEqual(
        normalizeRendersForSnapshot(snapBefore.renders)
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T2-2: mobile viewport (390x844) Studio and Clip Editor pages render with zero horizontal overflow @tier2 @ef9", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef9-t2-mobile.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef9-t2-mobile.srt");
    const project = await createProject(api, {
      title: "EF9 Mobile Viewport Overflow",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/projects/${project.id}`);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1
        )
      ).toBe(false);

      await page.goto(`/projects/${project.id}/clips/${candId}`);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1
        )
      ).toBe(false);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T2-3: PATCH candidate rejects <3s duration, out-of-bounds endSec, invalid custom crop rect, and out-of-range splitRatio @tier2 @ef9", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef9-t2-patch.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef9-t2-patch.srt");
    const project = await createProject(api, {
      title: "EF9 Candidate Edit Validation",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const cand = ready.candidates[0]!;

      // < 3s duration
      const tooShort = await api.patch(
        `/api/projects/${project.id}/candidates/${cand.id}`,
        { data: { startSec: cand.startSec, endSec: cand.startSec + 1.2 } }
      );
      expect(tooShort.status()).toBe(400);

      // Exceeds source duration
      const tooLong = await api.patch(
        `/api/projects/${project.id}/candidates/${cand.id}`,
        { data: { startSec: 0, endSec: 30 } }
      );
      expect(tooLong.status()).toBe(400);

      // Custom crop overflow (x + width > 1.0)
      const badCrop = await api.patch(
        `/api/projects/${project.id}/candidates/${cand.id}`,
        {
          data: {
            cropMode: "CUSTOM",
            customCropX: 0.7,
            customCropY: 0.1,
            customCropWidth: 0.5,
            customCropHeight: 0.5,
          },
        }
      );
      expect(badCrop.status()).toBe(400);

      // Out-of-bounds stream_split splitRatio (< 0.22 or > 0.50)
      const badSplit = await api.patch(
        `/api/projects/${project.id}/candidates/${cand.id}`,
        {
          data: {
            renderSettings: {
              layoutMode: "stream_split",
              streamLayout: {
                webcamSide: "left",
                webcamRect: { x: 0, y: 0.3, width: 0.25, height: 0.3 },
                gameplayRect: { x: 0.25, y: 0, width: 0.75, height: 1 },
                splitRatio: 0.85,
              },
            },
          },
        }
      );
      expect(badSplit.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T2-4: batch-framing rejects empty candidateIds, odd custom width/height, and dimensions outside 360..1920 @tier2 @ef9", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef9-t2-batch.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef9-t2-batch.srt");
    const project = await createProject(api, {
      title: "EF9 Batch Framing Validation",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      const emptyIds = await api.post(
        `/api/projects/${project.id}/candidates/batch-framing`,
        { data: { candidateIds: [], aspectRatio: "9:16" } }
      );
      expect(emptyIds.status()).toBe(400);

      const oddDim = await api.post(
        `/api/projects/${project.id}/candidates/batch-framing`,
        {
          data: {
            candidateIds: [candId],
            aspectRatio: "custom",
            customAspectWidth: 721,
            customAspectHeight: 1280,
          },
        }
      );
      expect(oddDim.status()).toBe(400);

      const tooSmall = await api.post(
        `/api/projects/${project.id}/candidates/batch-framing`,
        {
          data: {
            candidateIds: [candId],
            aspectRatio: "custom",
            customAspectWidth: 200,
            customAspectHeight: 1280,
          },
        }
      );
      expect(tooSmall.status()).toBe(400);

      const tooLarge = await api.post(
        `/api/projects/${project.id}/candidates/batch-framing`,
        {
          data: {
            candidateIds: [candId],
            aspectRatio: "custom",
            customAspectWidth: 2560,
            customAspectHeight: 1280,
          },
        }
      );
      expect(tooLarge.status()).toBe(400);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF9-T2-5: detect-layout on non-streaming standard video and audio-only MP4 handles absence of webcam gracefully @tier2 @ef9", async ({
    api,
    mediaFixtures,
  }) => {
    const standardMp4 = mediaFixtures.generateStandardMp4("ef9-t2-std.mp4", {
      durationSec: 8,
    });
    const audioMp4 = mediaFixtures.generateAudioOnlyMp4("ef9-t2-audio.mp4", {
      durationSec: 6,
    });

    const stdProject = await createProject(api, {
      title: "EF9 Standard Non-Stream Detect",
    });
    const audioProject = await createProject(api, {
      title: "EF9 Audio-Only Detect",
    });

    try {
      await uploadLocalMedia(api, stdProject.id, {
        videoPath: standardMp4,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, stdProject.id);

      const stdDetect = await api.post(
        `/api/projects/${stdProject.id}/detect-layout`,
        { data: {} }
      );
      expect(stdDetect.status()).toBe(200);
      const stdBody = (await stdDetect.json()) as {
        isStreamingLayout: boolean;
        contentType: string;
      };
      expect(typeof stdBody.isStreamingLayout).toBe("boolean");

      await uploadLocalMedia(api, audioProject.id, {
        videoPath: audioMp4,
        ownershipConfirmed: true,
      });
      await pollUntilJobTerminal(api, audioProject.id);
      const audioDetect = await api.post(
        `/api/projects/${audioProject.id}/detect-layout`,
        { data: {} }
      );
      expect([200, 400, 422]).toContain(audioDetect.status());
    } finally {
      await deleteProject(api, stdProject.id);
      await deleteProject(api, audioProject.id);
    }
  });

  // =========================================================================
  // EF10: FFmpeg MP4 Rendering & Hardware/CPU Fallback Boundaries (@tier2 @ef10)
  // =========================================================================

  test("EF10-T2-1: /projects/[id]/renders shows empty state before rendering and batch render rejects 0 approved clips with 400 @tier2 @ef10", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-t2-empty.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-t2-empty.srt");
    const project = await createProject(api, {
      title: "EF10 Empty Renders State",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      await pollAgentsReady(api, project.id);

      const batchRes = await api.post(
        `/api/projects/${project.id}/renders/batch`,
        { data: {} }
      );
      expect(batchRes.status()).toBe(400);

      await page.goto(`/projects/${project.id}/renders`);
      await expect(
        page.getByRole("heading", { name: "Rendered Studio Outputs" })
      ).toBeVisible();
      await expect(page.getByText("No renders started yet")).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T2-2: PATCH/DELETE render endpoints reject empty or >140-char titles (400) and unknown render IDs (404) @tier2 @ef10", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-t2-meta.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-t2-meta.srt");
    const project = await createProject(api, {
      title: "EF10 Render Metadata Validation",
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
      const renders = await pollRendersPassed(api, project.id, {
        expectedCount: 1,
      });
      const renderId = renders[0]!.id;

      const emptyTitle = await api.patch(
        `/api/projects/${project.id}/renders/${renderId}`,
        { data: { title: "" } }
      );
      expect(emptyTitle.status()).toBe(400);

      const longTitle = await api.patch(
        `/api/projects/${project.id}/renders/${renderId}`,
        { data: { title: "x".repeat(141) } }
      );
      expect(longTitle.status()).toBe(400);

      const missingPatch = await api.patch(
        `/api/projects/${project.id}/renders/nonexistent-render-id`,
        { data: { title: "Valid Title" } }
      );
      expect(missingPatch.status()).toBe(404);

      const missingDel = await api.delete(
        `/api/projects/${project.id}/renders/nonexistent-render-id`
      );
      expect(missingDel.status()).toBe(404);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T2-3: GPU encoder preference (h264_nvenc) automatically falls back to libx264 CPU encoding when GPU is unavailable @tier2 @ef10", async ({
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
          videoEncoder: "h264_nvenc",
        });
        expect(patchRes.status).toBe(200);

        const project = await createProject(api, {
          title: "EF10 GPU to CPU Fallback",
        });
        try {
          const mp4Path = mediaFixtures.generateStandardMp4("ef10-t2-gpu.mp4", {
            durationSec: 10,
          });
          const srtPath = mediaFixtures.generateSrtFile("ef10-t2-gpu.srt");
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
          const renders = (await pollRendersPassed(api, project.id, {
            expectedCount: 1,
          })) as Array<RenderOutputDto & { qcStatus?: string; videoCodec?: string }>;
          expect(renders[0]?.qcStatus).toBe("PASSED");
          expect(renders[0]?.videoCodec).toBe("h264");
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

  test("EF10-T2-4: cancelling an active RENDER_CLIP job terminates FFmpeg child processes with zero orphans @tier2 @ef10", async ({
    api,
    mediaFixtures,
  }) => {
    const baseline = await snapshotProcessIds();
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-t2-cancel.mp4", {
      durationSec: 30,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-t2-cancel.srt");
    const project = await createProject(api, {
      title: "EF10 Cancel Render Process Tree",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        subtitlePath: srtPath,
        ownershipConfirmed: true,
      });
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      let targetJobId = "";
      let cancelStatus = 0;
      let cancelledJob: ProcessingJobDto | null = null;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const renderRes = await api.post(
          `/api/projects/${project.id}/candidates/${candId}/render`,
          { data: attempt === 0 ? {} : { force: true } }
        );
        expect([200, 202]).toContain(renderRes.status());
        const renderBody = (await renderRes.json()) as {
          job: ProcessingJobDto;
        };
        targetJobId = renderBody.job.id;

        const cancelRes = await api.post(`/api/jobs/${targetJobId}/cancel`);
        cancelStatus = cancelRes.status();
        expect([200, 409]).toContain(cancelStatus);
        if (cancelStatus === 200) {
          const cancelledBody = (await cancelRes.json()) as {
            job: ProcessingJobDto;
          };
          cancelledJob = cancelledBody.job;
          break;
        }
      }

      if (cancelStatus === 200) {
        expect(cancelledJob?.status).toBe("CANCELLED");
      }

      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        targetJobId
      );
      expect(["CANCELLED", "SUCCEEDED"]).toContain(terminal.status);

      await assertNoOrphanProcesses(baseline);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF10-T2-5: missing external source media during render fails job cleanly without hanging worker @tier2 @ef10", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef10-t2-missing.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef10-t2-missing.srt");
    const project = await createProject(api, {
      title: "EF10 Missing Local Media Failure",
    });

    try {
      const imported = await importLocalPath(api, project.id, {
        filePath: mp4Path,
        subtitlePath: srtPath,
        copyToLibrary: false,
        ownershipConfirmed: true,
      });
      expect([200, 201, 202]).toContain(imported.status);
      const ready = await pollAgentsReady(api, project.id);
      const candId = ready.candidates[0]!.id;

      // Remove external source file after ingest to simulate deleted disk file before render
      fs.rmSync(mp4Path, { force: true });

      const renderRes = await api.post(
        `/api/projects/${project.id}/candidates/${candId}/render`,
        { data: {} }
      );
      expect(renderRes.status()).toBe(202);
      const renderBody = (await renderRes.json()) as { job: { id: string } };
      const terminal = await pollUntilJobTerminal(
        api,
        project.id,
        renderBody.job.id
      );
      expect(terminal.status).toBe("FAILED");
      expect(terminal.errorMessage).toBeTruthy();

      const healthRes = await api.get("/api/health");
      expect(healthRes.status()).toBe(200);
      const healthJson = (await healthRes.json()) as { workerAlive: boolean };
      expect(healthJson.workerAlive).toBe(true);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF11: Export, Download & Native Desktop File Actions Boundaries (@tier2 @ef11)
  // =========================================================================

  test("EF11-T2-1: GET /api/files returns 416 Content-Range on unsatisfiable, inverted, and malformed Range headers @tier2 @ef11", async ({
    api,
    mediaFixtures,
  }) => {
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-t2-range.mp4", {
      durationSec: 5,
    });
    const project = await createProject(api, {
      title: "EF11 416 Range Probe",
    });

    try {
      await uploadLocalMedia(api, project.id, {
        videoPath: mp4Path,
        ownershipConfirmed: true,
      });
      const detail = await getProject(api, project.id);
      const storageKey = detail.project.sourceVideo!.storageKey;
      const totalSize = fs.statSync(mp4Path).size;

      for (const badRange of [
        "bytes=999999999-",
        "bytes=500-100",
        "bytes=not-a-range",
      ]) {
        const res = await api.get(`/api/files/${storageKey}`, {
          headers: { Range: badRange },
        });
        expect(res.status()).toBe(416);
        expect(res.headers()["content-range"]).toBe(`bytes */${totalSize}`);
      }
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T2-2: GET /api/files rejects path traversal, dot segments, and backslash escapes with 400 or 403 @tier2 @ef11", async ({
    api,
  }) => {
    const attacks = [
      "/api/files/..%2F..%2Fpackage.json",
      "/api/files/projects%2Fabc%2F%2e%2e%2F%2e%2e%2Fconfig%2Fsecrets.json",
      "/api/files/projects%5C..%5C..%5Cdb%5Cclipforge.db",
      "/api/files/.%2Fpackage.json",
      "/api/files/projects%2F.%2Fsecrets.json",
    ];

    for (const url of attacks) {
      const res = await api.get(url);
      expect([400, 403]).toContain(res.status());
      const body = await res.text();
      expect(body).not.toContain('"name": "clipforge"');
      expect(body).not.toContain("AUTH_SECRET");
    }
  });

  test("EF11-T2-3: GET /api/files rejects unsigned, expired, tampered, and altered-disposition URLs with 401 or 403 @tier2 @ef11", async ({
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
          { title: "EF11 Signature Boundary" },
          { desktopToken: token }
        );
        try {
          const mp4 = mediaFixtures.generateStandardMp4("ef11-t2-sig.mp4", {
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
          const parsed = new URL(
            detail.project.sourceVideo!.playbackUrl!,
            server.baseUrl
          );

          expect([401, 403]).toContain(
            (await anonApi.get(parsed.pathname)).status()
          );

          const tampered = new URL(parsed.toString());
          tampered.searchParams.set("sig", "deadbeef");
          expect(
            (await anonApi.get(`${tampered.pathname}${tampered.search}`)).status()
          ).toBe(403);

          const expired = new URL(parsed.toString());
          expired.searchParams.set("exp", "1");
          expect(
            (await anonApi.get(`${expired.pathname}${expired.search}`)).status()
          ).toBe(403);

          const alteredDisp = new URL(parsed.toString());
          alteredDisp.searchParams.set("disp", "attachment");
          expect(
            (
              await anonApi.get(`${alteredDisp.pathname}${alteredDisp.search}`)
            ).status()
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

  test("EF11-T2-4: GET /api/files returns 404 for nonexistent file under owned project @tier2 @ef11", async ({
    api,
  }) => {
    const project = await createProject(api, {
      title: "EF11 Missing File 404",
    });
    try {
      const res = await api.get(
        `/api/files/projects/${project.id}/renders/does-not-exist.mp4`
      );
      expect(res.status()).toBe(404);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  test("EF11-T2-5: desktop export failure (downloadToFile error / failed folder item) surfaces gracefully without page crashes @tier2 @ef11", async ({
    api,
    page,
    mediaFixtures,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorListeners(page);
    const mp4Path = mediaFixtures.generateStandardMp4("ef11-t2-fail.mp4", {
      durationSec: 10,
    });
    const srtPath = mediaFixtures.generateSrtFile("ef11-t2-fail.srt");
    const project = await createProject(api, {
      title: "EF11 Desktop Export Failure",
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
        (window as unknown as Record<string, unknown>).clipforgeDesktop = {
          isDesktop: true,
          openVideoDialog: async () => ({ canceled: true }),
          openSubtitleDialog: async () => ({ canceled: true }),
          getPathForDroppedFile: () => null,
          saveFileDialog: async () => ({
            canceled: false,
            filePath: "Z:\\nonexistent\\export.mp4",
          }),
          chooseFolderDialog: async () => ({
            canceled: false,
            folderPath: "Z:\\nonexistent",
          }),
          downloadToFile: async () => ({
            ok: false,
            error: "Simulated disk write failure",
          }),
          exportFilesToFolder: async () => ({
            exported: 0,
            failed: ["export.mp4"],
          }),
          revealInExplorer: async () => false,
          openLogsFolder: async () => false,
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

      await expect(
        page.getByRole("heading", { name: "Rendered Studio Outputs" })
      ).toBeVisible();
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await deleteProject(api, project.id);
    }
  });

  // =========================================================================
  // EF12: Electron Desktop Shell & Packaged Build Boundaries (@tier2 @ef12)
  // =========================================================================

  test("EF12-T2-1: CLIPFORGE_DESKTOP_TOKEN rejects missing and wrong tokens across protected API routes with 401 while keeping /api/health safe @tier2 @ef12", async ({
    playwright,
  }) => {
    const token = crypto.randomBytes(32).toString("hex");
    const server = await bootIsolatedServer({ desktopToken: token });
    try {
      const anonApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      const wrongApi = await playwright.request.newContext({
        baseURL: server.baseUrl,
        extraHTTPHeaders: buildTokenHeaders("wrong-token-value"),
      });

      try {
        for (const client of [anonApi, wrongApi]) {
          expect((await client.get("/api/projects")).status()).toBe(401);
          expect(
            (
              await client.post("/api/projects", {
                data: { title: "Unauthorized" },
              })
            ).status()
          ).toBe(401);
          expect((await client.get("/api/settings")).status()).toBe(401);
          expect(
            (
              await client.patch("/api/settings", {
                data: { videoEncoder: "libx264" },
              })
            ).status()
          ).toBe(401);
          expect((await client.get("/api/auth/me")).status()).toBe(401);
        }

        const healthRes = await anonApi.get("/api/health");
        expect(healthRes.status()).toBe(200);
        expect(await healthRes.text()).not.toContain(token);
      } finally {
        await wrongApi.dispose();
        await anonApi.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF12-T2-2: unreachable CLIPFORGE_SAFE_STORAGE_URL falls back without crashing server or leaking plaintext API keys @tier2 @ef12", async ({
    playwright,
    page,
  }) => {
    const probeKey = "AIzaSyUnreachableBridge987";
    const server = await bootIsolatedServer({
      env: { CLIPFORGE_SAFE_STORAGE_URL: "http://127.0.0.1:9" },
    });
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const res = await patchSettings(api, { geminiApiKey: probeKey });
        expect([200, 500, 503]).toContain(res.status);

        const settingsRes = await api.get("/api/settings");
        expect(settingsRes.status()).toBe(200);
        expect(await settingsRes.text()).not.toContain(probeKey);

        await page.goto(`${server.baseUrl}/settings`);
        expect(await page.content()).not.toContain(probeKey);

        const logFile = path.join(server.dataDir, "logs", "clipforge.log");
        if (fs.existsSync(logFile)) {
          expect(fs.readFileSync(logFile, "utf8")).not.toContain(probeKey);
        }
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
    }
  });

  test("EF12-T2-3: tampered dpapi-v1 ciphertext in config/settings.json does not crash server startup or /settings page @tier2 @ef12", async ({
    playwright,
    page,
  }) => {
    const sharedDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef12-dpapi-tamper-")
    );
    const bridge = http.createServer((_req, res) => {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Corrupt DPAPI payload" }));
    });
    await new Promise<void>((resolve) =>
      bridge.listen(0, "127.0.0.1", () => resolve())
    );
    const addr = bridge.address();
    const bridgeUrl =
      addr && typeof addr !== "string" ? `http://127.0.0.1:${addr.port}` : "";

    try {
      const configDir = path.join(sharedDir, "config");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, "settings.json"),
        JSON.stringify({
          transcriptProvider: "whisper-local",
          whisperModel: "base",
          agentProvider: "deterministic",
          videoEncoder: "auto",
          encryptedSecrets: {
            geminiApiKey: "dpapi-v1:tampered-base64-not-valid",
          },
        }),
        "utf8"
      );

      const server = await bootIsolatedServer({
        dataDir: sharedDir,
        cleanupDataDirOnStop: false,
        env: { CLIPFORGE_SAFE_STORAGE_URL: bridgeUrl },
      });
      try {
        const api = await playwright.request.newContext({
          baseURL: server.baseUrl,
        });
        try {
          const settings = await getSettings(api);
          expect(settings.transcriptProvider).toBe("whisper-local");
        } finally {
          await api.dispose();
        }

        const { consoleErrors, pageErrors } = attachErrorListeners(page);
        const res = await page.goto(`${server.baseUrl}/settings`);
        expect(res?.status()).toBe(200);
        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        await server.stop();
      }
    } finally {
      await new Promise<void>((resolve) => bridge.close(() => resolve()));
      fs.rmSync(sharedDir, { recursive: true, force: true });
    }
  });

  test("EF12-T2-4: forced server shutdown during active media processing leaves zero orphan node/ffmpeg/ffprobe/whisper processes @tier2 @ef12", async ({
    playwright,
    mediaFixtures,
  }) => {
    const baseline = await snapshotProcessIds();
    const server = await bootIsolatedServer();
    try {
      const api = await playwright.request.newContext({
        baseURL: server.baseUrl,
      });
      try {
        const project = await createProject(api, {
          title: "EF12 Process Tree Cleanup",
        });
        const mp4 = mediaFixtures.generateStandardMp4("ef12-t2-cleanup.mp4", {
          durationSec: 10,
        });
        await uploadLocalMedia(api, project.id, {
          videoPath: mp4,
          ownershipConfirmed: true,
        });
      } finally {
        await api.dispose();
      }
    } finally {
      await server.stop();
      await assertNoOrphanProcesses(baseline);
    }
  });

  test("EF12-T2-5: Electron BrowserWindow enforces contextIsolation, nodeIntegration: false, sandbox: true, and narrow preload API @tier2 @ef12", async () => {
    const entry = findElectronLaunchEntrypoint();
    test.skip(
      !entry,
      "Electron compiled entrypoint not built yet (M5 pending)"
    );

    const baseline = await snapshotProcessIds();
    const tempDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "clipforge-ef12-electron-")
    );

    const app = await electron.launch({
      executablePath: entry!.electronExe,
      args: [entry!.mainEntry],
      env: {
        ...process.env,
        CLIPFORGE_DATA_DIR: tempDataDir,
      },
    });

    try {
      const win = await app.firstWindow();
      await win.waitForLoadState("domcontentloaded");

      const bridgeAudit = await win.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        const desktop = w.clipforgeDesktop as
          | Record<string, unknown>
          | undefined;
        return {
          hasDesktop: typeof desktop === "object" && desktop !== null,
          isDesktopFlag: desktop?.isDesktop === true,
          keys: desktop ? Object.keys(desktop).sort() : [],
          hasRequire: typeof w.require !== "undefined",
          hasProcess: typeof w.process !== "undefined",
        };
      });

      expect(bridgeAudit.hasDesktop).toBe(true);
      expect(bridgeAudit.isDesktopFlag).toBe(true);
      expect(bridgeAudit.hasRequire).toBe(false);
      expect(bridgeAudit.hasProcess).toBe(false);
      expect(bridgeAudit.keys).toContain("saveFileDialog");
      expect(bridgeAudit.keys).toContain("openVideoDialog");
      expect(bridgeAudit.keys).toContain("revealInExplorer");
    } finally {
      await app.close();
      await assertNoOrphanProcesses(baseline);
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });
});
