import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from "child_process";
import { randomUUID } from "crypto";

export interface RegisteredProcessMeta {
  id: string;
  pid?: number;
  label: string;
  command: string;
  jobId?: string;
  startedAt: number;
}

interface RegisteredProcessEntry extends RegisteredProcessMeta {
  child: ChildProcess;
}

interface ProcessRegistryState {
  active: Map<string, RegisteredProcessEntry>;
  shuttingDown: boolean;
  exitHookInstalled: boolean;
}

const globalForRegistry = globalThis as unknown as {
  __clipforgeProcessRegistry?: ProcessRegistryState;
};

function getRegistryState(): ProcessRegistryState {
  if (!globalForRegistry.__clipforgeProcessRegistry) {
    globalForRegistry.__clipforgeProcessRegistry = {
      active: new Map<string, RegisteredProcessEntry>(),
      shuttingDown: false,
      exitHookInstalled: false,
    };
  }
  return globalForRegistry.__clipforgeProcessRegistry;
}

export function createAbortError(message = "Operation aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  (err as Error & { code?: string }).code = "ABORT_ERR";
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { name?: unknown; code?: unknown };
  return record.name === "AbortError" || record.code === "ABORT_ERR";
}

export function spawnSafe(
  command: string,
  args: string[],
  options?: SpawnOptions
): ChildProcess {
  return spawn(command, args, {
    ...options,
    windowsHide: true,
  });
}

export function spawnSyncSafe(
  command: string,
  args: string[],
  options?: SpawnSyncOptions
): SpawnSyncReturns<Buffer | string> {
  return spawnSync(command, args, {
    ...options,
    windowsHide: true,
  });
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        resolve();
      };

      const safetyTimer = setTimeout(done, 5000);
      if (typeof safetyTimer.unref === "function") {
        safetyTimer.unref();
      }

      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.once("error", done);
        killer.once("close", done);
      } catch {
        done();
      }
    });
    return;
  }

  // POSIX: try process group first (requires detached: true on spawn), then direct PID
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Ignore ESRCH / EPERM when process is not a group leader
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Ignore ESRCH when process has already exited
  }
}

export function killProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      // Best-effort during process exit
    }
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Ignore
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Ignore
  }
}

export async function killChildProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  const alreadyExited =
    child.exitCode !== null || child.signalCode !== null;

  const waitForExit = alreadyExited
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(waitTimer);
          child.removeListener("close", done);
          child.removeListener("exit", done);
          resolve();
        };
        const waitTimer = setTimeout(done, 1500);
        if (typeof waitTimer.unref === "function") {
          waitTimer.unref();
        }
        child.once("close", done);
        child.once("exit", done);
      });

  if (pid && pid > 0) {
    await killProcessTree(pid);
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited
  }

  await waitForExit;
}

function killAllActiveProcessesSync(): void {
  const state = getRegistryState();
  for (const entry of state.active.values()) {
    if (entry.pid && entry.pid > 0) {
      killProcessTreeSync(entry.pid);
    } else {
      try {
        entry.child.kill("SIGKILL");
      } catch {
        // Ignore
      }
    }
  }
  state.active.clear();
}

function ensureExitHookInstalled(): void {
  const state = getRegistryState();
  if (state.exitHookInstalled) return;
  state.exitHookInstalled = true;
  process.once("exit", killAllActiveProcessesSync);
}

export function registerChildProcess(
  child: ChildProcess,
  opts: {
    label: string;
    command: string;
    jobId?: string;
    signal?: AbortSignal;
    onAbort?: () => void;
  }
): () => void {
  ensureExitHookInstalled();
  const state = getRegistryState();
  const id = randomUUID();
  const entry: RegisteredProcessEntry = {
    id,
    pid: child.pid,
    label: opts.label,
    command: opts.command,
    jobId: opts.jobId,
    child,
    startedAt: Date.now(),
  };

  state.active.set(id, entry);

  let cleaned = false;
  const handleAbort = () => {
    if (opts.onAbort) {
      opts.onAbort();
    } else {
      void killChildProcessTree(child);
    }
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    state.active.delete(id);
    child.removeListener("close", cleanup);
    child.removeListener("exit", cleanup);
    child.removeListener("error", cleanup);
    if (opts.signal) {
      opts.signal.removeEventListener("abort", handleAbort);
    }
  };

  child.once("close", cleanup);
  child.once("exit", cleanup);
  child.once("error", cleanup);

  if (opts.signal) {
    if (opts.signal.aborted) {
      handleAbort();
    } else {
      opts.signal.addEventListener("abort", handleAbort, { once: true });
    }
  }

  return cleanup;
}

export async function killProcessesForJob(jobId: string): Promise<number> {
  const state = getRegistryState();
  const matches = Array.from(state.active.values()).filter(
    (entry) => entry.jobId === jobId
  );
  if (matches.length === 0) return 0;

  await Promise.allSettled(
    matches.map((entry) => killChildProcessTree(entry.child))
  );
  for (const entry of matches) {
    state.active.delete(entry.id);
  }
  return matches.length;
}

export async function killAllActiveProcesses(): Promise<number> {
  const state = getRegistryState();
  const entries = Array.from(state.active.values());
  if (entries.length === 0) return 0;

  await Promise.allSettled(
    entries.map((entry) => killChildProcessTree(entry.child))
  );
  for (const entry of entries) {
    state.active.delete(entry.id);
  }
  return entries.length;
}

export async function shutdownProcessRegistry(): Promise<number> {
  const state = getRegistryState();
  state.shuttingDown = true;
  return killAllActiveProcesses();
}

export function isProcessRegistryShuttingDown(): boolean {
  return getRegistryState().shuttingDown;
}

export function getActiveProcessCount(): number {
  return getRegistryState().active.size;
}

export function listActiveProcesses(): RegisteredProcessMeta[] {
  return Array.from(getRegistryState().active.values()).map((entry) => ({
    id: entry.id,
    pid: entry.pid,
    label: entry.label,
    command: entry.command,
    jobId: entry.jobId,
    startedAt: entry.startedAt,
  }));
}

export function resetProcessRegistryForTests(): void {
  const state = getRegistryState();
  state.active.clear();
  state.shuttingDown = false;
}
