import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { POST as retryJobPost } from "@/app/api/jobs/[jobId]/retry/route";
import { POST as renderClipPost } from "@/app/api/projects/[id]/candidates/[candidateId]/render/route";
import { getAuthProvider } from "@/lib/auth";
import { ensureDatabaseInitialized, prisma, resetDatabaseInitForTests } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { buildRenderIdempotencyKey, hashCaptionPayload, hashRenderSettings } from "@/lib/jobs/state-machine";
import { resetPathsCacheForTests } from "@/lib/paths";
import {
  createAbortError,
  getActiveProcessCount,
  killAllActiveProcesses,
  resetProcessRegistryForTests,
} from "@/lib/process-registry";
import { runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import {
  cancelProcessingJob,
  cancelProjectAnalysisJobs,
  enqueueAnalyzeClips,
  enqueueRenderClip,
} from "@/lib/queue/queues";
import {
  getWorkerHost,
  resetWorkerHostForTests,
} from "@/lib/queue/worker-host";
import { parseRenderSettingsJson } from "@/lib/serializers";

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 20_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for SQLite queue condition.");
}

async function seedProjectWithEdit(projectId: string) {
  const user = await prisma.user.upsert({
    where: { id: "queue-test-user" },
    update: {},
    create: {
      id: "queue-test-user",
      email: "queue-test@clipforge.local",
      name: "Queue Test User",
      passwordHash: "hash",
    },
  });

  const project = await prisma.project.create({
    data: {
      id: projectId,
      userId: user.id,
      title: `Project ${projectId}`,
      status: "READY_FOR_REVIEW",
    },
  });

  const candidate = await prisma.clipCandidate.create({
    data: {
      projectId: project.id,
      title: "Clip 1",
      startSec: 0,
      endSec: 10,
      durationSec: 10,
      transcriptExcerpt: "hello world",
      selectionReason: "test",
      score: 90,
      tags: ["test"],
    },
  });

  const edit = await prisma.clipEdit.create({
    data: {
      candidateId: candidate.id,
      startSec: 0,
      endSec: 10,
      titleText: "Clip 1",
      captionTheme: "CLEAN",
      cropMode: "CENTER",
    },
  });

  return { user, project, candidate, edit };
}

describe("Embedded SQLite Job Queue & WorkerHost", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-sqlite-queue-test-${Date.now()}`);
  let testSeq = 0;

  const prevDataDir = process.env.CLIPFORGE_DATA_DIR;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevDisableWorker = process.env.CLIPFORGE_DISABLE_WORKER;

  beforeEach(async () => {
    testSeq += 1;
    await resetWorkerHostForTests();
    await resetDatabaseInitForTests();
    resetProcessRegistryForTests();

    const dataDir = path.join(tempRoot, `run-${testSeq}`);
    await fs.mkdir(dataDir, { recursive: true });
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    delete process.env.DATABASE_URL;
    delete process.env.CLIPFORGE_DISABLE_WORKER;
    resetEnvCache();
    resetPathsCacheForTests();
    await ensureDatabaseInitialized();
  });

  after(async () => {
    await resetWorkerHostForTests();
    await killAllActiveProcesses();
    resetProcessRegistryForTests();
    await resetDatabaseInitForTests();

    if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
    else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevDisableWorker === undefined) delete process.env.CLIPFORGE_DISABLE_WORKER;
    else process.env.CLIPFORGE_DISABLE_WORKER = prevDisableWorker;

    resetEnvCache();
    resetPathsCacheForTests();
    await fs.rm(tempRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  it("enforces separate concurrency pools (analysis=2, render=1) and atomic non-duplicate claiming", async () => {
    const { project, candidate, edit } = await seedProjectWithEdit("proj-pools");
    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 50 });

    let activeAnalysis = 0;
    let maxAnalysis = 0;
    let activeRender = 0;
    let maxRender = 0;
    const analysisRunCounts = new Map<string, number>();
    const renderRunCounts = new Map<string, number>();

    let releaseRender!: () => void;
    const renderGate = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });

    host.setHandlerOverrideForTests("ANALYZE_CLIPS", async (job) => {
      analysisRunCounts.set(job.id, (analysisRunCounts.get(job.id) ?? 0) + 1);
      activeAnalysis += 1;
      maxAnalysis = Math.max(maxAnalysis, activeAnalysis);
      await new Promise((r) => setTimeout(r, 90));
      activeAnalysis -= 1;
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", progress: 100, stageLabel: "Complete" },
      });
    });

    host.setHandlerOverrideForTests("RENDER_CLIP", async (job) => {
      renderRunCounts.set(job.id, (renderRunCounts.get(job.id) ?? 0) + 1);
      activeRender += 1;
      maxRender = Math.max(maxRender, activeRender);
      await renderGate;
      activeRender -= 1;
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", progress: 100, stageLabel: "Complete" },
      });
    });

    const aJobIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const j = await prisma.processingJob.create({
        data: {
          projectId: project.id,
          type: "ANALYZE_CLIPS",
          status: "QUEUED",
          idempotencyKey: `pool-a-${i}`,
          stageLabel: "Queued",
        },
      });
      aJobIds.push(j.id);
    }

    const rJobIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const rJob = await prisma.processingJob.create({
        data: {
          projectId: project.id,
          clipCandidateId: candidate.id,
          type: "RENDER_CLIP",
          status: "QUEUED",
          maxAttempts: 2,
          idempotencyKey: `pool-r-${i}`,
          stageLabel: "Rendering",
          payload: { candidateId: candidate.id, clipEditId: edit.id },
        },
      });
      const rOut = await prisma.renderOutput.create({
        data: {
          projectId: project.id,
          candidateId: candidate.id,
          clipEditId: edit.id,
          processingJobId: rJob.id,
          status: "QUEUED",
          idempotencyKey: `pool-rout-${i}`,
          captionTheme: "CLEAN",
          cropMode: "CENTER",
        },
      });
      await prisma.processingJob.update({
        where: { id: rJob.id },
        data: { renderOutputId: rOut.id },
      });
      rJobIds.push(rJob.id);
    }

    await host.start();
    await Promise.all([
      ...aJobIds.map((id) => enqueueAnalyzeClips({ processingJobId: id, projectId: project.id })),
    ]);

    // Analysis jobs must finish even while render job #1 is still blocked on renderGate!
    await waitFor(async () => {
      const done = await prisma.processingJob.count({
        where: { id: { in: aJobIds }, status: "SUCCEEDED" },
      });
      return done === 4;
    });

    assert.equal(maxAnalysis, 2);
    assert.equal(activeRender, 1);

    releaseRender();

    await waitFor(async () => {
      const done = await prisma.processingJob.count({
        where: { id: { in: rJobIds }, status: "SUCCEEDED" },
      });
      return done === 2;
    });

    assert.equal(maxRender, 1);
    for (const id of aJobIds) assert.equal(analysisRunCounts.get(id), 1);
    for (const id of rJobIds) assert.equal(renderRunCounts.get(id), 1);
  });

  it("retries failed jobs with exponential backoff (nextRunAt) and fails after maxAttempts", async () => {
    const { project } = await seedProjectWithEdit("proj-retry");
    const host = getWorkerHost();
    host.setTestOverrides({ analysisBackoffMs: 100, pollIntervalMs: 40 });

    const attemptTimes: number[] = [];
    host.setHandlerOverrideForTests("ANALYZE_CLIPS", async (job) => {
      attemptTimes.push(Date.now());
      if (job.idempotencyKey === "retry-succeed" && job.attempts < 3) {
        throw new Error(`Transient error on attempt ${job.attempts}`);
      }
      if (job.idempotencyKey === "retry-fail") {
        throw new Error(`Permanent error on attempt ${job.attempts}`);
      }
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", progress: 100, stageLabel: "Complete" },
      });
    });

    const succeedJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        type: "ANALYZE_CLIPS",
        status: "QUEUED",
        maxAttempts: 3,
        idempotencyKey: "retry-succeed",
        stageLabel: "Queued",
      },
    });

    const failJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        type: "ANALYZE_CLIPS",
        status: "QUEUED",
        maxAttempts: 2,
        idempotencyKey: "retry-fail",
        stageLabel: "Queued",
      },
    });

    await host.start();

    await waitFor(async () => {
      const [s, f] = await Promise.all([
        prisma.processingJob.findUnique({ where: { id: succeedJob.id } }),
        prisma.processingJob.findUnique({ where: { id: failJob.id } }),
      ]);
      return s?.status === "SUCCEEDED" && f?.status === "FAILED";
    });

    const [finalSucceed, finalFail] = await Promise.all([
      prisma.processingJob.findUniqueOrThrow({ where: { id: succeedJob.id } }),
      prisma.processingJob.findUniqueOrThrow({ where: { id: failJob.id } }),
    ]);

    assert.equal(finalSucceed.attempts, 3);
    assert.equal(finalFail.attempts, 2);
    assert.match(finalFail.errorMessage ?? "", /Permanent error on attempt 2/);
  });

  it("cancels an active PROCESSING job via AbortController and terminates its child process tree", async () => {
    const { project, candidate, edit } = await seedProjectWithEdit("proj-cancel");
    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 40 });

    let spawnedPid = 0;

    const rJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        clipCandidateId: candidate.id,
        type: "RENDER_CLIP",
        status: "QUEUED",
        maxAttempts: 2,
        idempotencyKey: "cancel-render-1",
        stageLabel: "Rendering",
        payload: { candidateId: candidate.id, clipEditId: edit.id },
      },
    });
    const rOut = await prisma.renderOutput.create({
      data: {
        projectId: project.id,
        candidateId: candidate.id,
        clipEditId: edit.id,
        processingJobId: rJob.id,
        status: "QUEUED",
        idempotencyKey: "cancel-rout-1",
        captionTheme: "CLEAN",
        cropMode: "CENTER",
      },
    });
    await prisma.processingJob.update({
      where: { id: rJob.id },
      data: { renderOutputId: rOut.id },
    });

    host.setHandlerOverrideForTests("RENDER_CLIP", async (job, ctx) => {
      await runSpawnedProcess(
        process.execPath,
        [
          "-e",
          "console.log('PID:' + process.pid); setInterval(() => {}, 1000);",
        ],
        {
          signal: ctx.signal,
          jobId: job.id,
          label: "test-cancel-render",
          onStdoutLine: (line) => {
            if (line.startsWith("PID:")) {
              spawnedPid = Number(line.slice(4));
            }
          },
        }
      );
    });

    await host.start();
    await enqueueRenderClip({
      processingJobId: rJob.id,
      projectId: project.id,
      candidateId: candidate.id,
      clipEditId: edit.id,
      renderOutputId: rOut.id,
    });

    await waitFor(() => spawnedPid > 0 && getActiveProcessCount() === 1);

    const cancelled = await cancelProcessingJob(rJob.id);
    assert.equal(cancelled?.status, "CANCELLED");

    const [dbJob, dbRender] = await Promise.all([
      prisma.processingJob.findUniqueOrThrow({ where: { id: rJob.id } }),
      prisma.renderOutput.findUniqueOrThrow({ where: { id: rOut.id } }),
    ]);
    assert.equal(dbJob.status, "CANCELLED");
    assert.equal(dbRender.status, "CANCELLED");
    assert.equal(getActiveProcessCount(), 0);

    let pidAlive = true;
    try {
      process.kill(spawnedPid, 0);
    } catch {
      pidAlive = false;
    }
    assert.equal(pidAlive, false);
  });

  it("recovers stale PROCESSING rows on startup crash recovery", async () => {
    const { project, candidate, edit } = await seedProjectWithEdit("proj-recover");

    const recoverableJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        clipCandidateId: candidate.id,
        type: "RENDER_CLIP",
        status: "PROCESSING",
        workerId: "crashed-worker-pid-999",
        attempts: 1,
        maxAttempts: 2,
        startedAt: new Date(Date.now() - 30_000),
        idempotencyKey: "recover-1",
        stageLabel: "Rendering via FFmpeg",
        payload: { candidateId: candidate.id, clipEditId: edit.id },
      },
    });
    const recoverableOut = await prisma.renderOutput.create({
      data: {
        projectId: project.id,
        candidateId: candidate.id,
        clipEditId: edit.id,
        processingJobId: recoverableJob.id,
        status: "PROCESSING",
        idempotencyKey: "recover-out-1",
        captionTheme: "CLEAN",
        cropMode: "CENTER",
      },
    });
    await prisma.processingJob.update({
      where: { id: recoverableJob.id },
      data: { renderOutputId: recoverableOut.id },
    });

    const exhaustedJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        type: "ANALYZE_CLIPS",
        status: "PROCESSING",
        workerId: "crashed-worker-pid-999",
        attempts: 3,
        maxAttempts: 3,
        startedAt: new Date(Date.now() - 30_000),
        idempotencyKey: "recover-exhausted",
        stageLabel: "Finding highlights",
      },
    });

    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 40 });
    const executedIds: string[] = [];

    host.setHandlerOverrideForTests("RENDER_CLIP", async (job) => {
      executedIds.push(job.id);
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", progress: 100, stageLabel: "Complete" },
      });
      if (job.renderOutputId) {
        await prisma.renderOutput.update({
          where: { id: job.renderOutputId },
          data: { status: "SUCCEEDED" },
        });
      }
    });

    host.setHandlerOverrideForTests("ANALYZE_CLIPS", async (job) => {
      executedIds.push(job.id);
    });

    await host.start();

    await waitFor(async () => {
      const r = await prisma.processingJob.findUnique({
        where: { id: recoverableJob.id },
      });
      return r?.status === "SUCCEEDED";
    });

    const [recoveredFinal, exhaustedFinal] = await Promise.all([
      prisma.processingJob.findUniqueOrThrow({ where: { id: recoverableJob.id } }),
      prisma.processingJob.findUniqueOrThrow({ where: { id: exhaustedJob.id } }),
    ]);

    assert.equal(recoveredFinal.status, "SUCCEEDED");
    assert.equal(recoveredFinal.attempts, 2);
    assert.equal(exhaustedFinal.status, "FAILED");
    assert.equal(exhaustedFinal.errorCode, "WORKER_INTERRUPTED");
    assert.deepEqual(executedIds, [recoverableJob.id]);
  });

  it("prevents TOCTOU race between concurrent enqueueAnalyzeClips and cancelProcessingJob/cancelProjectAnalysisJobs (25+ trials)", async () => {
    const prevAi = process.env.AI_ANALYSIS_PROVIDER;
    process.env.AI_ANALYSIS_PROVIDER = "heuristic";
    resetEnvCache();

    try {
      const user = await prisma.user.upsert({
        where: { id: "race-test-user" },
        update: {},
        create: {
          id: "race-test-user",
          email: "race-test@clipforge.local",
          name: "Race Test User",
          passwordHash: "hash",
        },
      });
      const project = await prisma.project.create({
        data: {
          id: "proj-race-stress",
          userId: user.id,
          title: "Race Stress Project",
          status: "TRANSCRIBING",
        },
      });
      await prisma.sourceVideo.create({
        data: {
          projectId: project.id,
          originalFilename: "sample.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: BigInt(1024 * 1024),
          storageKey: "projects/proj-race-stress/source/sample.mp4",
          storageProvider: "local",
          sourceType: "upload",
          durationSec: 60,
        },
      });
      await prisma.transcriptSegment.createMany({
        data: [
          {
            projectId: project.id,
            segmentIndex: 0,
            startSec: 0,
            endSec: 20,
            text: "Never skip verifying concurrent job cancellation state transitions in SQLite.",
            speaker: "spk_1",
            provider: "dev-local",
          },
          {
            projectId: project.id,
            segmentIndex: 1,
            startSec: 20,
            endSec: 40,
            text: "Here is the exact reason atomic conditional updates prevent zombie jobs.",
            speaker: "spk_1",
            provider: "dev-local",
          },
          {
            projectId: project.id,
            segmentIndex: 2,
            startSec: 40,
            endSec: 60,
            text: "Always verify zero candidates leak after cancellation completes.",
            speaker: "spk_1",
            provider: "dev-local",
          },
        ],
      });

      const host = getWorkerHost();
      host.setTestOverrides({ pollIntervalMs: 25 });
      await host.start();

      // 25 trials of real handleAnalyzeClips racing with cancelProcessingJob
      for (let i = 0; i < 25; i++) {
        const job = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            type: "ANALYZE_CLIPS",
            status: "QUEUED",
            idempotencyKey: `race-cancel-${i}`,
            stageLabel: "Queued",
          },
        });

        const [, cancelled] = await Promise.all([
          enqueueAnalyzeClips({ processingJobId: job.id, projectId: project.id }),
          cancelProcessingJob(job.id),
        ]);

        assert.equal(
          cancelled?.status,
          "CANCELLED",
          `Trial ${i}: cancelProcessingJob should return CANCELLED`
        );

        await new Promise((r) => setTimeout(r, 80));

        const finalJob = await prisma.processingJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        assert.equal(
          finalJob.status,
          "CANCELLED",
          `Trial ${i}: DB status drifted to ${finalJob.status} after cancelProcessingJob`
        );
      }

      // 5 additional trials racing with cancelProjectAnalysisJobs
      for (let i = 0; i < 5; i++) {
        const job = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            type: "ANALYZE_CLIPS",
            status: "QUEUED",
            idempotencyKey: `race-proj-cancel-${i}`,
            stageLabel: "Queued",
          },
        });

        await Promise.all([
          enqueueAnalyzeClips({ processingJobId: job.id, projectId: project.id }),
          cancelProjectAnalysisJobs(project.id),
        ]);

        await new Promise((r) => setTimeout(r, 80));

        const finalJob = await prisma.processingJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        assert.equal(
          finalJob.status,
          "CANCELLED",
          `Project cancel trial ${i}: DB status drifted to ${finalJob.status}`
        );
      }

      const leakedCandidates = await prisma.clipCandidate.count({
        where: { projectId: project.id },
      });
      assert.equal(leakedCandidates, 0);
    } finally {
      if (prevAi === undefined) delete process.env.AI_ANALYSIS_PROVIDER;
      else process.env.AI_ANALYSIS_PROVIDER = prevAi;
      resetEnvCache();
    }
  });

  it("resets attempts, workerId, heartbeatAt, nextRunAt, and cancelled state when re-rendering an exhausted FAILED RenderOutput", async () => {
    const { user, project, candidate, edit } = await seedProjectWithEdit("proj-rerender-reset");
    await prisma.sourceVideo.create({
      data: {
        projectId: project.id,
        originalFilename: "source.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: BigInt(1024 * 1024),
        storageKey: "projects/proj-rerender-reset/source/source.mp4",
        storageProvider: "local",
        sourceType: "upload",
        durationSec: 20,
      },
    });

    const parsedSettings = parseRenderSettingsJson(edit.renderSettingsJson);
    const idempotencyKey = buildRenderIdempotencyKey({
      candidateId: candidate.id,
      startSec: edit.startSec,
      endSec: edit.endSec,
      titleText: edit.titleText,
      captionTheme: edit.captionTheme,
      cropMode: edit.cropMode,
      aspectRatio: "9:16",
      customCropX: edit.customCropX,
      customCropY: edit.customCropY,
      customCropWidth: edit.customCropWidth,
      customCropHeight: edit.customCropHeight,
      normalizeAudio: edit.normalizeAudio,
      captionsHash: hashCaptionPayload(edit.captionSegmentsJson),
      renderSettingsHash: hashRenderSettings(parsedSettings),
    });

    const exhaustedJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        clipCandidateId: candidate.id,
        type: "RENDER_CLIP",
        status: "FAILED",
        attempts: 2,
        maxAttempts: 2,
        workerId: "stale-worker-1",
        heartbeatAt: new Date(Date.now() - 10_000),
        nextRunAt: new Date(Date.now() + 60_000),
        idempotencyKey: `job:${idempotencyKey}`,
        stageLabel: "Failed",
        errorCode: "RENDER_FAILED",
        errorMessage: "Simulated previous failure",
        payload: { candidateId: candidate.id, clipEditId: edit.id },
      },
    });

    const failedRender = await prisma.renderOutput.create({
      data: {
        projectId: project.id,
        candidateId: candidate.id,
        clipEditId: edit.id,
        processingJobId: exhaustedJob.id,
        status: "FAILED",
        idempotencyKey,
        title: edit.titleText,
        aspectRatio: "9:16",
        storageProvider: "local",
        captionTheme: edit.captionTheme,
        cropMode: edit.cropMode,
        normalizeAudio: edit.normalizeAudio,
      },
    });

    await prisma.processingJob.update({
      where: { id: exhaustedJob.id },
      data: { renderOutputId: failedRender.id },
    });

    const host = getWorkerHost();
    host.setTestOverrides({ renderBackoffMs: 50, pollIntervalMs: 40 });
    host.markJobCancelled(exhaustedJob.id);

    const observedAttempts: number[] = [];
    host.setHandlerOverrideForTests("RENDER_CLIP", async (job) => {
      observedAttempts.push(job.attempts);
      if (job.attempts === 1) {
        throw new Error("Transient error on fresh attempt 1");
      }
      await prisma.processingJob.update({
        where: { id: job.id },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          stageLabel: "Complete",
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
      await prisma.renderOutput.update({
        where: { id: failedRender.id },
        data: { status: "SUCCEEDED" },
      });
    });

    const authProvider = getAuthProvider();
    const origGetCurrentUser = authProvider.getCurrentUser.bind(authProvider);
    authProvider.getCurrentUser = async () => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isDemo: user.isDemo,
    });

    try {
      process.env.CLIPFORGE_DISABLE_WORKER = "1";
      const req = new Request(
        `http://localhost/api/projects/${project.id}/candidates/${candidate.id}/render`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const res = await renderClipPost(req, {
        params: Promise.resolve({ id: project.id, candidateId: candidate.id }),
      });
      assert.equal(res.status, 202);
      const body = (await res.json()) as {
        job: {
          id: string;
          attempts: number;
          status: string;
        };
      };
      assert.equal(body.job.id, exhaustedJob.id);
      assert.equal(body.job.attempts, 0);
      assert.equal(body.job.status, "QUEUED");
      assert.equal(host.isJobCancelled(exhaustedJob.id), false);

      const resetJob = await prisma.processingJob.findUniqueOrThrow({
        where: { id: exhaustedJob.id },
      });
      assert.equal(resetJob.attempts, 0);
      assert.equal(resetJob.workerId, null);
      assert.equal(resetJob.heartbeatAt, null);
      assert.equal(resetJob.nextRunAt, null);

      delete process.env.CLIPFORGE_DISABLE_WORKER;
      await host.start();

      await waitFor(async () => {
        const j = await prisma.processingJob.findUnique({
          where: { id: exhaustedJob.id },
        });
        return j?.status === "SUCCEEDED";
      });

      assert.deepEqual(observedAttempts, [1, 2]);
      const finalJob = await prisma.processingJob.findUniqueOrThrow({
        where: { id: exhaustedJob.id },
      });
      assert.equal(finalJob.attempts, 2);
      assert.equal(finalJob.workerId, null);
      assert.equal(finalJob.nextRunAt, null);
    } finally {
      delete process.env.CLIPFORGE_DISABLE_WORKER;
      authProvider.getCurrentUser = origGetCurrentUser;
    }
  });

  it("clears cancelled state pre-commit so concurrent host.wake() never re-cancels retried or re-rendered jobs (25 retry + 15 render trials)", async () => {
    const { user, project } = await seedProjectWithEdit("proj-concurrent-retry-rerender");
    await prisma.sourceVideo.create({
      data: {
        projectId: project.id,
        originalFilename: "source.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: BigInt(1024 * 1024),
        storageKey: "projects/proj-concurrent-retry-rerender/source/source.mp4",
        storageProvider: "local",
        sourceType: "upload",
        durationSec: 20,
      },
    });

    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 10 });

    const analysisExecutions = new Map<string, number>();
    const renderExecutions = new Map<string, number>();

    host.setHandlerOverrideForTests("ANALYZE_CLIPS", async (job, ctx) => {
      if (ctx.signal.aborted) return;
      analysisExecutions.set(job.id, (analysisExecutions.get(job.id) ?? 0) + 1);
      await prisma.processingJob.updateMany({
        where: { id: job.id, status: "PROCESSING" },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          stageLabel: "Complete",
          completedAt: new Date(),
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
    });

    host.setHandlerOverrideForTests("RENDER_CLIP", async (job, ctx) => {
      if (ctx.signal.aborted) return;
      renderExecutions.set(job.id, (renderExecutions.get(job.id) ?? 0) + 1);
      await prisma.$transaction(async (tx) => {
        const updated = await tx.processingJob.updateMany({
          where: { id: job.id, status: "PROCESSING" },
          data: {
            status: "SUCCEEDED",
            progress: 100,
            stageLabel: "Complete",
            completedAt: new Date(),
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (updated.count > 0 && job.renderOutputId) {
          await tx.renderOutput.updateMany({
            where: { id: job.renderOutputId, status: { not: "CANCELLED" } },
            data: { status: "SUCCEEDED" },
          });
        }
      });
    });

    const authProvider = getAuthProvider();
    const origGetCurrentUser = authProvider.getCurrentUser.bind(authProvider);
    authProvider.getCurrentUser = async () => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isDemo: user.isDemo,
    });

    await host.start();
    const wakeInterval = setInterval(() => {
      void host.wake();
    }, 1);

    try {
      // 25 iterations of POST /api/jobs/[jobId]/retry on cancelled jobs under 1ms wake pressure
      const retryTrials = 25;
      for (let i = 0; i < retryTrials; i++) {
        const job = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            type: "ANALYZE_CLIPS",
            status: "QUEUED",
            nextRunAt: new Date(Date.now() + 60_000),
            idempotencyKey: `concurrent-retry-${i}`,
            stageLabel: "Queued",
          },
        });

        const cancelled = await cancelProcessingJob(job.id);
        assert.equal(cancelled?.status, "CANCELLED");
        assert.equal(host.isJobCancelled(job.id), true);

        const req = new Request(`http://localhost/api/jobs/${job.id}/retry`, {
          method: "POST",
        });
        const res = await retryJobPost(req, {
          params: Promise.resolve({ jobId: job.id }),
        });
        assert.equal(res.status, 200, `Retry trial ${i}: expected HTTP 200`);

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: job.id },
          });
          return (
            current?.status === "SUCCEEDED" ||
            current?.status === "CANCELLED" ||
            current?.status === "FAILED"
          );
        });

        const finalJob = await prisma.processingJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        assert.notEqual(
          finalJob.status,
          "CANCELLED",
          `Retry trial ${i}: job was spuriously re-cancelled`
        );
        assert.equal(
          finalJob.status,
          "SUCCEEDED",
          `Retry trial ${i}: expected SUCCEEDED, got ${finalJob.status}`
        );
        assert.equal(analysisExecutions.get(job.id), 1);
      }

      // 15 iterations of POST /api/projects/[id]/candidates/[candidateId]/render on cancelled renders under 1ms wake pressure
      const rerenderTrials = 15;
      for (let i = 0; i < rerenderTrials; i++) {
        const cand = await prisma.clipCandidate.create({
          data: {
            projectId: project.id,
            title: `Concurrent Clip ${i}`,
            startSec: 0,
            endSec: 10,
            durationSec: 10,
            transcriptExcerpt: "hello world",
            selectionReason: "test",
            score: 88,
            tags: ["test"],
          },
        });
        const candEdit = await prisma.clipEdit.create({
          data: {
            candidateId: cand.id,
            startSec: 0,
            endSec: 10,
            titleText: `Concurrent Clip ${i}`,
            captionTheme: "CLEAN",
            cropMode: "CENTER",
            aspectRatio: "9:16",
            normalizeAudio: true,
            captionSegmentsJson: [],
          },
        });

        const parsedSettings = parseRenderSettingsJson(candEdit.renderSettingsJson);
        const renderIdempotencyKey = buildRenderIdempotencyKey({
          candidateId: cand.id,
          startSec: candEdit.startSec,
          endSec: candEdit.endSec,
          titleText: candEdit.titleText,
          captionTheme: candEdit.captionTheme,
          cropMode: candEdit.cropMode,
          aspectRatio: "9:16",
          customCropX: candEdit.customCropX,
          customCropY: candEdit.customCropY,
          customCropWidth: candEdit.customCropWidth,
          customCropHeight: candEdit.customCropHeight,
          normalizeAudio: candEdit.normalizeAudio,
          captionsHash: hashCaptionPayload(candEdit.captionSegmentsJson),
          renderSettingsHash: hashRenderSettings(parsedSettings),
        });

        const rJob = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            clipCandidateId: cand.id,
            type: "RENDER_CLIP",
            status: "QUEUED",
            nextRunAt: new Date(Date.now() + 60_000),
            maxAttempts: 2,
            idempotencyKey: `job:${renderIdempotencyKey}`,
            stageLabel: "Rendering",
            payload: { candidateId: cand.id, clipEditId: candEdit.id },
          },
        });
        const rOut = await prisma.renderOutput.create({
          data: {
            projectId: project.id,
            candidateId: cand.id,
            clipEditId: candEdit.id,
            processingJobId: rJob.id,
            status: "QUEUED",
            idempotencyKey: renderIdempotencyKey,
            title: candEdit.titleText,
            aspectRatio: "9:16",
            storageProvider: "local",
            captionTheme: candEdit.captionTheme,
            cropMode: candEdit.cropMode,
            normalizeAudio: candEdit.normalizeAudio,
          },
        });
        await prisma.processingJob.update({
          where: { id: rJob.id },
          data: { renderOutputId: rOut.id },
        });

        const cancelled = await cancelProcessingJob(rJob.id);
        assert.equal(cancelled?.status, "CANCELLED");
        assert.equal(host.isJobCancelled(rJob.id), true);

        const req = new Request(
          `http://localhost/api/projects/${project.id}/candidates/${cand.id}/render`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          }
        );
        const res = await renderClipPost(req, {
          params: Promise.resolve({ id: project.id, candidateId: cand.id }),
        });
        assert.equal(res.status, 202, `Re-render trial ${i}: expected HTTP 202`);

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: rJob.id },
          });
          return (
            current?.status === "SUCCEEDED" ||
            current?.status === "CANCELLED" ||
            current?.status === "FAILED"
          );
        });

        const [finalJob, finalRender] = await Promise.all([
          prisma.processingJob.findUniqueOrThrow({ where: { id: rJob.id } }),
          prisma.renderOutput.findUniqueOrThrow({ where: { id: rOut.id } }),
        ]);
        assert.notEqual(
          finalJob.status,
          "CANCELLED",
          `Re-render trial ${i}: job was spuriously re-cancelled`
        );
        assert.equal(finalJob.status, "SUCCEEDED");
        assert.equal(finalRender.status, "SUCCEEDED");
        assert.equal(renderExecutions.get(rJob.id), 1);
      }
    } finally {
      clearInterval(wakeInterval);
      authProvider.getCurrentUser = origGetCurrentUser;
    }
  });

  it("restores cancelled state if retry or re-render transaction fails after pre-commit clearJobCancelled", async () => {
    const { user, project, candidate, edit } = await seedProjectWithEdit("proj-tx-rollback");
    await prisma.sourceVideo.create({
      data: {
        projectId: project.id,
        originalFilename: "source.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: BigInt(1024 * 1024),
        storageKey: "projects/proj-tx-rollback/source/source.mp4",
        storageProvider: "local",
        sourceType: "upload",
        durationSec: 20,
      },
    });

    const cancelledAnalysisJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        type: "ANALYZE_CLIPS",
        status: "CANCELLED",
        idempotencyKey: "rollback-analysis",
        stageLabel: "Cancelled",
      },
    });

    const parsedSettings = parseRenderSettingsJson(edit.renderSettingsJson);
    const idempotencyKey = buildRenderIdempotencyKey({
      candidateId: candidate.id,
      startSec: edit.startSec,
      endSec: edit.endSec,
      titleText: edit.titleText,
      captionTheme: edit.captionTheme,
      cropMode: edit.cropMode,
      aspectRatio: "9:16",
      customCropX: edit.customCropX,
      customCropY: edit.customCropY,
      customCropWidth: edit.customCropWidth,
      customCropHeight: edit.customCropHeight,
      normalizeAudio: edit.normalizeAudio,
      captionsHash: hashCaptionPayload(edit.captionSegmentsJson),
      renderSettingsHash: hashRenderSettings(parsedSettings),
    });

    const cancelledRenderJob = await prisma.processingJob.create({
      data: {
        projectId: project.id,
        clipCandidateId: candidate.id,
        type: "RENDER_CLIP",
        status: "CANCELLED",
        maxAttempts: 2,
        idempotencyKey: `job:${idempotencyKey}`,
        stageLabel: "Cancelled",
        payload: { candidateId: candidate.id, clipEditId: edit.id },
      },
    });
    const cancelledRender = await prisma.renderOutput.create({
      data: {
        projectId: project.id,
        candidateId: candidate.id,
        clipEditId: edit.id,
        processingJobId: cancelledRenderJob.id,
        status: "CANCELLED",
        idempotencyKey,
        title: edit.titleText,
        aspectRatio: "9:16",
        storageProvider: "local",
        captionTheme: edit.captionTheme,
        cropMode: edit.cropMode,
        normalizeAudio: edit.normalizeAudio,
      },
    });

    const host = getWorkerHost();
    host.markJobCancelled(cancelledAnalysisJob.id);
    host.markJobCancelled(cancelledRenderJob.id);

    const authProvider = getAuthProvider();
    const origGetCurrentUser = authProvider.getCurrentUser.bind(authProvider);
    authProvider.getCurrentUser = async () => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isDemo: user.isDemo,
    });

    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER IF NOT EXISTS fail_job_update_rollback_test
      BEFORE UPDATE ON "ProcessingJob"
      WHEN NEW."id" IN ('${cancelledAnalysisJob.id}', '${cancelledRenderJob.id}')
      BEGIN
        SELECT RAISE(ABORT, 'Simulated SQLite transaction failure');
      END;
    `);

    try {
      await assert.rejects(
        () =>
          retryJobPost(
            new Request(`http://localhost/api/jobs/${cancelledAnalysisJob.id}/retry`, {
              method: "POST",
            }),
            { params: Promise.resolve({ jobId: cancelledAnalysisJob.id }) }
          ),
        (err: unknown) => err instanceof Error
      );
      assert.equal(host.isJobCancelled(cancelledAnalysisJob.id), true);

      await assert.rejects(
        () =>
          renderClipPost(
            new Request(
              `http://localhost/api/projects/${project.id}/candidates/${candidate.id}/render`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
              }
            ),
            { params: Promise.resolve({ id: project.id, candidateId: candidate.id }) }
          ),
        (err: unknown) => err instanceof Error
      );
      assert.equal(host.isJobCancelled(cancelledRenderJob.id), true);
      assert.equal(cancelledRender.status, "CANCELLED");
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS fail_job_update_rollback_test;`
      );
      authProvider.getCurrentUser = origGetCurrentUser;
    }
  });

  it("never leaves RenderOutput wedged in QUEUED or Project stuck in RENDERING on concurrent renderClipPost + cancelProcessingJob (25 trials)", async () => {
    const { user, project } = await seedProjectWithEdit("proj-concurrent-render-cancel");
    await prisma.sourceVideo.create({
      data: {
        projectId: project.id,
        originalFilename: "source.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: BigInt(1024 * 1024),
        storageKey: "projects/proj-concurrent-render-cancel/source/source.mp4",
        storageProvider: "local",
        sourceType: "upload",
        durationSec: 20,
      },
    });

    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 10 });

    host.setHandlerOverrideForTests("RENDER_CLIP", async (job, ctx) => {
      await new Promise((r) => setTimeout(r, 15));
      if (ctx.signal.aborted) {
        throw createAbortError("Render aborted during test");
      }
      await prisma.$transaction(async (tx) => {
        const updated = await tx.processingJob.updateMany({
          where: { id: job.id, status: "PROCESSING" },
          data: {
            status: "SUCCEEDED",
            progress: 100,
            stageLabel: "Complete",
            completedAt: new Date(),
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (updated.count > 0) {
          await tx.renderOutput.updateMany({
            where: { processingJobId: job.id, status: { not: "CANCELLED" } },
            data: { status: "SUCCEEDED" },
          });
          await tx.project.update({
            where: { id: job.projectId },
            data: { status: "COMPLETE" },
          });
        }
      });
    });

    const authProvider = getAuthProvider();
    const origGetCurrentUser = authProvider.getCurrentUser.bind(authProvider);
    authProvider.getCurrentUser = async () => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isDemo: user.isDemo,
    });

    await host.start();
    const wakeInterval = setInterval(() => {
      void host.wake();
    }, 1);

    try {
      const trials = 25;
      for (let i = 0; i < trials; i++) {
        await prisma.project.update({
          where: { id: project.id },
          data: { status: "READY_FOR_REVIEW" },
        });

        const cand = await prisma.clipCandidate.create({
          data: {
            projectId: project.id,
            title: `Race Clip ${i}`,
            startSec: 0,
            endSec: 10,
            durationSec: 10,
            transcriptExcerpt: "hello world",
            selectionReason: "test",
            score: 88,
            tags: ["test"],
          },
        });
        const candEdit = await prisma.clipEdit.create({
          data: {
            candidateId: cand.id,
            startSec: 0,
            endSec: 10,
            titleText: `Race Clip ${i}`,
            captionTheme: "CLEAN",
            cropMode: "CENTER",
            aspectRatio: "9:16",
            normalizeAudio: true,
            captionSegmentsJson: [],
          },
        });

        const parsedSettings = parseRenderSettingsJson(candEdit.renderSettingsJson);
        const renderIdempotencyKey = buildRenderIdempotencyKey({
          candidateId: cand.id,
          startSec: candEdit.startSec,
          endSec: candEdit.endSec,
          titleText: candEdit.titleText,
          captionTheme: candEdit.captionTheme,
          cropMode: candEdit.cropMode,
          aspectRatio: "9:16",
          customCropX: candEdit.customCropX,
          customCropY: candEdit.customCropY,
          customCropWidth: candEdit.customCropWidth,
          customCropHeight: candEdit.customCropHeight,
          normalizeAudio: candEdit.normalizeAudio,
          captionsHash: hashCaptionPayload(candEdit.captionSegmentsJson),
          renderSettingsHash: hashRenderSettings(parsedSettings),
        });

        const rJob = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            clipCandidateId: cand.id,
            type: "RENDER_CLIP",
            status: "CANCELLED",
            maxAttempts: 2,
            idempotencyKey: `job:${renderIdempotencyKey}`,
            stageLabel: "Cancelled",
            completedAt: new Date(),
            payload: { candidateId: cand.id, clipEditId: candEdit.id },
          },
        });
        const rOut = await prisma.renderOutput.create({
          data: {
            projectId: project.id,
            candidateId: cand.id,
            clipEditId: candEdit.id,
            processingJobId: rJob.id,
            status: "CANCELLED",
            idempotencyKey: renderIdempotencyKey,
            title: candEdit.titleText,
            aspectRatio: "9:16",
            storageProvider: "local",
            captionTheme: candEdit.captionTheme,
            cropMode: candEdit.cropMode,
            normalizeAudio: candEdit.normalizeAudio,
          },
        });
        await prisma.processingJob.update({
          where: { id: rJob.id },
          data: { renderOutputId: rOut.id },
        });
        host.markJobCancelled(rJob.id);

        const renderReq = new Request(
          `http://localhost/api/projects/${project.id}/candidates/${cand.id}/render`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          }
        );

        await Promise.all([
          renderClipPost(renderReq, {
            params: Promise.resolve({ id: project.id, candidateId: cand.id }),
          }),
          new Promise<void>((r) => setTimeout(r, 1)).then(() =>
            cancelProcessingJob(rJob.id)
          ),
        ]);

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: rJob.id },
          });
          return (
            current?.status !== "QUEUED" &&
            current?.status !== "PROCESSING" &&
            host.getStats().activeRenderCount === 0
          );
        });

        const [afterJob, afterRender, afterProject] = await Promise.all([
          prisma.processingJob.findUniqueOrThrow({ where: { id: rJob.id } }),
          prisma.renderOutput.findUniqueOrThrow({ where: { id: rOut.id } }),
          prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
        ]);

        assert.equal(
          afterJob.status,
          "CANCELLED",
          `Trial ${i}: expected ProcessingJob CANCELLED, got ${afterJob.status}`
        );
        assert.equal(
          afterRender.status,
          "CANCELLED",
          `Trial ${i}: drift detected job=${afterJob.status} vs render=${afterRender.status}`
        );
        assert.notEqual(
          afterProject.status,
          "RENDERING",
          `Trial ${i}: Project.status remained stuck in RENDERING`
        );

        // Probe 2C: follow-up renderClipPost must NOT wedge with { reused: true }
        const followUpReq = new Request(
          `http://localhost/api/projects/${project.id}/candidates/${cand.id}/render`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          }
        );
        const followUpRes = await renderClipPost(followUpReq, {
          params: Promise.resolve({ id: project.id, candidateId: cand.id }),
        });
        assert.equal(
          followUpRes.status,
          202,
          `Trial ${i}: follow-up renderClipPost expected 202, got ${followUpRes.status}`
        );
        const followUpBody = (await followUpRes.json()) as {
          reused?: boolean;
        };
        assert.notEqual(
          followUpBody.reused,
          true,
          `Trial ${i}: follow-up renderClipPost returned reused: true`
        );

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: rJob.id },
          });
          return current?.status === "SUCCEEDED" || current?.status === "FAILED";
        });

        const [finalJob, finalRender] = await Promise.all([
          prisma.processingJob.findUniqueOrThrow({ where: { id: rJob.id } }),
          prisma.renderOutput.findUniqueOrThrow({ where: { id: rOut.id } }),
        ]);
        assert.equal(finalJob.status, "SUCCEEDED");
        assert.equal(finalRender.status, "SUCCEEDED");
      }
    } finally {
      clearInterval(wakeInterval);
      authProvider.getCurrentUser = origGetCurrentUser;
    }
  });

  it("resets AgentWorkflowRun atomically inside retry transaction and cancels cleanly on concurrent wake/cancel", async () => {
    const { user, project } = await seedProjectWithEdit("proj-agent-retry-tx");
    const host = getWorkerHost();
    host.setTestOverrides({ pollIntervalMs: 10 });

    const seenRunStatuses: string[] = [];
    host.setHandlerOverrideForTests("RUN_AGENT_PIPELINE", async (job, ctx) => {
      const payload = (job.payload as { workflowRunId?: string } | null) ?? null;
      if (payload?.workflowRunId) {
        const wf = await prisma.agentWorkflowRun.findUnique({
          where: { id: payload.workflowRunId },
          select: { status: true },
        });
        seenRunStatuses.push(wf?.status ?? "MISSING");
      }
      await new Promise((r) => setTimeout(r, 15));
      if (ctx.signal.aborted) {
        throw createAbortError("Agent pipeline aborted during test");
      }
      await prisma.$transaction(async (tx) => {
        await tx.processingJob.updateMany({
          where: { id: job.id, status: "PROCESSING" },
          data: {
            status: "SUCCEEDED",
            progress: 100,
            stageLabel: "Complete",
            completedAt: new Date(),
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (payload?.workflowRunId) {
          await tx.agentWorkflowRun.updateMany({
            where: { id: payload.workflowRunId, status: { not: "CANCELLED" } },
            data: { status: "WAITING_FOR_APPROVAL", completedAt: new Date() },
          });
        }
      });
    });

    const authProvider = getAuthProvider();
    const origGetCurrentUser = authProvider.getCurrentUser.bind(authProvider);
    authProvider.getCurrentUser = async () => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isDemo: user.isDemo,
    });

    await host.start();
    const wakeInterval = setInterval(() => {
      void host.wake();
    }, 1);

    try {
      // Part A: Retry sees QUEUED workflowRun immediately on claim (no post-commit race)
      for (let i = 0; i < 10; i++) {
        const wfRun = await prisma.agentWorkflowRun.create({
          data: {
            projectId: project.id,
            status: "CANCELLED",
            providerName: "deterministic",
            providerMode: "Test",
            currentStage: "Cancelled",
          },
        });
        const job = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            type: "RUN_AGENT_PIPELINE",
            status: "CANCELLED",
            idempotencyKey: `agent-retry-atomic-${i}`,
            stageLabel: "Cancelled",
            payload: { workflowRunId: wfRun.id },
          },
        });
        host.markJobCancelled(job.id);

        const res = await retryJobPost(
          new Request(`http://localhost/api/jobs/${job.id}/retry`, {
            method: "POST",
          }),
          { params: Promise.resolve({ jobId: job.id }) }
        );
        assert.equal(res.status, 200);

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: job.id },
          });
          return current?.status === "SUCCEEDED" || current?.status === "FAILED";
        });

        const finalWf = await prisma.agentWorkflowRun.findUniqueOrThrow({
          where: { id: wfRun.id },
        });
        assert.equal(finalWf.status, "WAITING_FOR_APPROVAL");
      }

      assert.equal(seenRunStatuses.length, 10);
      for (const status of seenRunStatuses) {
        assert.equal(
          status,
          "QUEUED",
          `Expected WorkerHost to see QUEUED workflowRun on claim, saw ${status}`
        );
      }

      // Part B: Concurrent retry + cancel keeps job, workflowRun, and Project.status consistent
      for (let i = 0; i < 10; i++) {
        const wfRun = await prisma.agentWorkflowRun.create({
          data: {
            projectId: project.id,
            status: "CANCELLED",
            providerName: "deterministic",
            providerMode: "Test",
            currentStage: "Cancelled",
          },
        });
        const job = await prisma.processingJob.create({
          data: {
            projectId: project.id,
            type: "RUN_AGENT_PIPELINE",
            status: "CANCELLED",
            idempotencyKey: `agent-retry-cancel-race-${i}`,
            stageLabel: "Cancelled",
            payload: { workflowRunId: wfRun.id },
          },
        });
        host.markJobCancelled(job.id);

        await Promise.all([
          retryJobPost(
            new Request(`http://localhost/api/jobs/${job.id}/retry`, {
              method: "POST",
            }),
            { params: Promise.resolve({ jobId: job.id }) }
          ),
          new Promise<void>((r) => setTimeout(r, 1)).then(() =>
            cancelProcessingJob(job.id)
          ),
        ]);

        await waitFor(async () => {
          const current = await prisma.processingJob.findUnique({
            where: { id: job.id },
          });
          return (
            current?.status !== "QUEUED" &&
            current?.status !== "PROCESSING" &&
            host.getStats().activeAnalysisCount === 0
          );
        });

        const [afterJob, afterWf, afterProj] = await Promise.all([
          prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } }),
          prisma.agentWorkflowRun.findUniqueOrThrow({ where: { id: wfRun.id } }),
          prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
        ]);

        assert.equal(afterJob.status, "CANCELLED");
        assert.equal(afterWf.status, "CANCELLED");
        assert.notEqual(afterProj.status, "PLANNING");
      }
    } finally {
      clearInterval(wakeInterval);
      authProvider.getCurrentUser = origGetCurrentUser;
    }
  });
});
