import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { AntigravitySdkBridgeProvider } from "@/lib/agents/providers/antigravity-sdk-provider";
import { AgentOrchestrator } from "@/lib/agents/orchestrator";
import { resetAgentProviderCache } from "@/lib/agents/provider";
import { ensureDatabaseInitialized, prisma, resetDatabaseInitForTests } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import {
  resetBinaryPathsCacheForTests,
  resolveFfmpegPath,
  resolveFfprobePath,
  runSpawnedBufferProcess,
  runSpawnedProcess,
} from "@/lib/ffmpeg/binaries";
import { resetPathsCacheForTests } from "@/lib/paths";
import {
  getActiveProcessCount,
  isAbortError,
  killAllActiveProcesses,
  killProcessesForJob,
  listActiveProcesses,
  resetProcessRegistryForTests,
} from "@/lib/process-registry";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Timed out waiting for condition.");
}

describe("process registry, tree cleanup, AbortSignal, and packaged resources resolution", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-proc-reg-test-${Date.now()}`);

  after(async () => {
    await killAllActiveProcesses();
    resetProcessRegistryForTests();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("tracks active processes and removes them on normal exit", async () => {
    resetProcessRegistryForTests();
    assert.equal(getActiveProcessCount(), 0);

    const res = await runSpawnedProcess(
      process.execPath,
      ["-e", "console.log('hello-registry')"],
      { label: "test-echo", jobId: "job-normal" }
    );
    assert.equal(res.code, 0);
    assert.match(res.stdout, /hello-registry/);
    assert.equal(getActiveProcessCount(), 0);

    const bufRes = await runSpawnedBufferProcess(
      process.execPath,
      ["-e", "process.stdout.write(Buffer.from([1,2,3,4]))"],
      { label: "test-buf" }
    );
    assert.equal(bufRes.code, 0);
    assert.deepEqual(Array.from(bufRes.stdout), [1, 2, 3, 4]);
    assert.equal(getActiveProcessCount(), 0);
  });

  it("kills full process tree (child + grandchild PIDs) on AbortSignal", async () => {
    resetProcessRegistryForTests();
    const controller = new AbortController();

    let parentPid = 0;
    let grandchildPid = 0;

    const childScript = `
      const { spawn } = require("child_process");
      const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
      console.log(JSON.stringify({ parentPid: process.pid, grandchildPid: gc.pid }));
      setInterval(() => {}, 1000);
    `;

    const procPromise = runSpawnedProcess(process.execPath, ["-e", childScript], {
      signal: controller.signal,
      label: "test-tree-parent",
      jobId: "job-tree",
      onStdoutLine: (line) => {
        try {
          const parsed = JSON.parse(line) as {
            parentPid?: number;
            grandchildPid?: number;
          };
          if (parsed.parentPid) parentPid = parsed.parentPid;
          if (parsed.grandchildPid) grandchildPid = parsed.grandchildPid;
        } catch {
          // Ignore
        }
      },
    });

    await waitFor(() => parentPid > 0 && grandchildPid > 0);
    assert.equal(isPidAlive(parentPid), true);
    assert.equal(isPidAlive(grandchildPid), true);
    assert.equal(getActiveProcessCount(), 1);

    controller.abort();

    await assert.rejects(
      () => procPromise,
      (err) => isAbortError(err)
    );

    assert.equal(getActiveProcessCount(), 0);
    await waitFor(() => !isPidAlive(parentPid) && !isPidAlive(grandchildPid), 4000);
    assert.equal(isPidAlive(parentPid), false);
    assert.equal(isPidAlive(grandchildPid), false);
  });

  it("rejects immediately without spawning on pre-aborted AbortSignal", async () => {
    resetProcessRegistryForTests();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        runSpawnedProcess(process.execPath, ["-e", "console.log('nope')"], {
          signal: controller.signal,
        }),
      (err) => isAbortError(err)
    );
    await assert.rejects(
      () =>
        runSpawnedBufferProcess(process.execPath, ["-e", "console.log('nope')"], {
          signal: controller.signal,
        }),
      (err) => isAbortError(err)
    );
    assert.equal(getActiveProcessCount(), 0);
  });

  it("terminates timed-out child processes cleanly", async () => {
    resetProcessRegistryForTests();
    await assert.rejects(
      () =>
        runSpawnedProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          timeoutMs: 120,
          label: "test-timeout",
        }),
      /timed out/i
    );
    assert.equal(getActiveProcessCount(), 0);
  });

  it("kills processes selectively by jobId and globally via killAllActiveProcesses", async () => {
    resetProcessRegistryForTests();
    const p1 = runSpawnedProcess(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { jobId: "job-alpha", label: "alpha" }
    ).catch(() => undefined);

    const p2 = runSpawnedProcess(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { jobId: "job-beta", label: "beta" }
    ).catch(() => undefined);

    await waitFor(() => getActiveProcessCount() === 2);
    assert.equal(listActiveProcesses().length, 2);

    const killedAlpha = await killProcessesForJob("job-alpha");
    assert.equal(killedAlpha, 1);
    await waitFor(() => getActiveProcessCount() === 1);

    const killedRest = await killAllActiveProcesses();
    assert.equal(killedRest, 1);
    assert.equal(getActiveProcessCount(), 0);

    await Promise.all([p1, p2]);
  });

  it("resolves FFmpeg/FFprobe and antigravity_bridge.py from CLIPFORGE_RESOURCES_PATH and cancels Antigravity bridge tasks", async () => {
    const resDir = path.join(tempRoot, "resources");
    const binDir = path.join(resDir, "bin", "win-x64");
    const scriptsDir = path.join(resDir, "scripts");
    await fs.mkdir(binDir, { recursive: true });
    await fs.mkdir(scriptsDir, { recursive: true });

    const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const ffprobeName = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
    const fakeFfmpeg = path.join(binDir, ffmpegName);
    const fakeFfprobe = path.join(binDir, ffprobeName);
    await fs.writeFile(fakeFfmpeg, "stub-ffmpeg", "utf8");
    await fs.writeFile(fakeFfprobe, "stub-ffprobe", "utf8");

    const fakeBridge = path.join(scriptsDir, "antigravity_bridge.py");
    await fs.writeFile(
      fakeBridge,
      `if (process.argv.includes("--check")) {
        console.log(JSON.stringify({ available: true, model: "stub-bridge" }));
      } else {
        setInterval(() => {}, 1000);
      }`,
      "utf8"
    );

    const prevRes = process.env.CLIPFORGE_RESOURCES_PATH;
    const prevFfmpeg = process.env.FFMPEG_PATH;
    const prevFfprobe = process.env.FFPROBE_PATH;
    const prevPython = process.env.ANTIGRAVITY_PYTHON_PATH;

    try {
      process.env.CLIPFORGE_RESOURCES_PATH = resDir;
      delete process.env.FFMPEG_PATH;
      delete process.env.FFPROBE_PATH;
      process.env.ANTIGRAVITY_PYTHON_PATH = process.execPath;
      resetEnvCache();
      resetBinaryPathsCacheForTests();

      assert.equal(resolveFfmpegPath(), fakeFfmpeg);
      assert.equal(resolveFfprobePath(), fakeFfprobe);

      const provider = new AntigravitySdkBridgeProvider();
      const health = await provider.checkAvailability();
      assert.equal(health.available, true);
      assert.equal(health.model, "stub-bridge");

      const handle = await provider.createTask({
        projectId: "proj-1",
        workflowRunId: "wf-1",
        agentRole: "PROJECT_DIRECTOR",
        taskType: "DIRECTOR_PLAN",
        payload: {},
      });

      const execPromise = provider.executeTask({
        handle,
        systemPrompt: "sys",
        userPrompt: "usr",
        jsonSchema: {},
        context: {},
        jobId: "job-agy-1",
      });

      await waitFor(() => getActiveProcessCount() === 1);
      await provider.cancelTask(handle);

      const result = await execPromise;
      assert.equal(result.status, "CANCELLED");
      assert.equal(getActiveProcessCount(), 0);
    } finally {
      if (prevRes === undefined) delete process.env.CLIPFORGE_RESOURCES_PATH;
      else process.env.CLIPFORGE_RESOURCES_PATH = prevRes;
      if (prevFfmpeg === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = prevFfmpeg;
      if (prevFfprobe === undefined) delete process.env.FFPROBE_PATH;
      else process.env.FFPROBE_PATH = prevFfprobe;
      if (prevPython === undefined) delete process.env.ANTIGRAVITY_PYTHON_PATH;
      else process.env.ANTIGRAVITY_PYTHON_PATH = prevPython;
      resetEnvCache();
      resetBinaryPathsCacheForTests();
    }
  });

  it("aborts AgentOrchestrator.runProjectPipeline, kills spawned bridge process tree, and skips deterministic fallback", async () => {
    resetProcessRegistryForTests();
    const resDir = path.join(tempRoot, "orch-resources");
    const scriptsDir = path.join(resDir, "scripts");
    const dataDir = path.join(tempRoot, "orch-data");
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });

    const fakeBridge = path.join(scriptsDir, "antigravity_bridge.py");
    await fs.writeFile(
      fakeBridge,
      `if (process.argv.includes("--check")) {
        console.log(JSON.stringify({ available: true, model: "stub-bridge" }));
      } else {
        setInterval(() => {}, 1000);
      }`,
      "utf8"
    );

    const prevRes = process.env.CLIPFORGE_RESOURCES_PATH;
    const prevPython = process.env.ANTIGRAVITY_PYTHON_PATH;
    const prevAgent = process.env.AGENT_PROVIDER;
    const prevDataDir = process.env.CLIPFORGE_DATA_DIR;
    const prevDbUrl = process.env.DATABASE_URL;

    try {
      await resetDatabaseInitForTests();
      process.env.CLIPFORGE_DATA_DIR = dataDir;
      delete process.env.DATABASE_URL;
      process.env.CLIPFORGE_RESOURCES_PATH = resDir;
      process.env.ANTIGRAVITY_PYTHON_PATH = process.execPath;
      process.env.AGENT_PROVIDER = "antigravity-sdk";
      resetEnvCache();
      resetPathsCacheForTests();
      resetAgentProviderCache();
      await ensureDatabaseInitialized();

      const user = await prisma.user.create({
        data: {
          id: "orch-cancel-user",
          email: "orch-cancel@clipforge.local",
          name: "Orch Cancel User",
          passwordHash: "hash",
        },
      });
      const project = await prisma.project.create({
        data: {
          id: "proj-orch-cancel",
          userId: user.id,
          title: "Orch Cancel Project",
          status: "PLANNING",
        },
      });
      await prisma.sourceVideo.create({
        data: {
          projectId: project.id,
          originalFilename: "source.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: BigInt(1024),
          storageKey: "projects/proj-orch-cancel/source/source.mp4",
          storageProvider: "local",
          sourceType: "upload",
          durationSec: 45,
        },
      });
      await prisma.transcriptSegment.create({
        data: {
          projectId: project.id,
          segmentIndex: 0,
          startSec: 0,
          endSec: 20,
          text: "Never leave orphaned Python bridge processes behind on cancellation.",
          speaker: "spk_1",
          provider: "dev-local",
        },
      });

      const controller = new AbortController();
      const jobId = "job-orch-bridge-cancel";

      const pipelinePromise = AgentOrchestrator.runProjectPipeline({
        projectId: project.id,
        processingJobId: jobId,
        signal: controller.signal,
      });

      await waitFor(
        () =>
          getActiveProcessCount() === 1 &&
          listActiveProcesses().some((p) => p.jobId === jobId),
        5000
      );

      controller.abort();

      await assert.rejects(
        () => pipelinePromise,
        (err) => isAbortError(err)
      );

      assert.equal(getActiveProcessCount(), 0);
      const candidatesCount = await prisma.clipCandidate.count({
        where: { projectId: project.id },
      });
      assert.equal(candidatesCount, 0);

      const runs = await prisma.agentWorkflowRun.findMany({
        where: { projectId: project.id },
      });
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, "CANCELLED");
    } finally {
      await killAllActiveProcesses();
      resetProcessRegistryForTests();
      await resetDatabaseInitForTests();
      if (prevRes === undefined) delete process.env.CLIPFORGE_RESOURCES_PATH;
      else process.env.CLIPFORGE_RESOURCES_PATH = prevRes;
      if (prevPython === undefined) delete process.env.ANTIGRAVITY_PYTHON_PATH;
      else process.env.ANTIGRAVITY_PYTHON_PATH = prevPython;
      if (prevAgent === undefined) delete process.env.AGENT_PROVIDER;
      else process.env.AGENT_PROVIDER = prevAgent;
      if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
      else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      resetEnvCache();
      resetPathsCacheForTests();
      resetAgentProviderCache();
    }
  });
});
