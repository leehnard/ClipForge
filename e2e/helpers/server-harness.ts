import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(path.resolve(process.cwd(), "package.json"));

export type ServerLaunchMode = "auto" | "standalone" | "start" | "dev";
export type ResolvedServerMode = "standalone" | "start" | "dev";

export interface BootServerOptions {
  dataDir?: string;
  env?: Record<string, string>;
  desktopToken?: string;
  mode?: ServerLaunchMode;
  startupTimeoutMs?: number;
  allowDegraded?: boolean;
  cleanupDataDirOnStop?: boolean;
}

export interface ServerHandle {
  baseUrl: string;
  port: number;
  dataDir: string;
  pid: number | null;
  mode: ResolvedServerMode;
  logs: {
    getStdout: () => string;
    getStderr: () => string;
  };
  stop: () => Promise<void>;
}

const MAX_LOG_CHARS = 65_536;

function appendCapped(existing: string, chunk: string): string {
  const combined = existing + chunk;
  if (combined.length <= MAX_LOG_CHARS) {
    return combined;
  }
  return combined.slice(combined.length - MAX_LOG_CHARS);
}

export async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", (err) => reject(err));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() =>
          reject(new Error("Failed to resolve ephemeral port from net.Server."))
        );
        return;
      }
      const { port } = address;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(port);
        }
      });
    });
  });
}

const ALLOWED_BASE_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "ComSpec",
  "COMSPEC",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
] as const;

const BLANKED_DOTENV_KEYS = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "REDIS_URL",
  "AUTH_SECRET",
  "STORAGE_SIGNING_SECRET",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ENDPOINT",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_FORCE_PATH_STYLE",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "ANTIGRAVITY_LITERT_MODEL_PATH",
  "FFMPEG_PATH",
  "FFPROBE_PATH",
  "CLIPFORGE_DESKTOP_TOKEN",
] as const;

export interface BuildEnvOptions {
  port: number;
  baseUrl: string;
  dataDir: string;
  mode: ResolvedServerMode;
  desktopToken?: string;
  envOverrides?: Record<string, string>;
}

export function buildSanitizedServerEnv(
  opts: BuildEnvOptions
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};

  for (const key of ALLOWED_BASE_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }

  for (const key of BLANKED_DOTENV_KEYS) {
    env[key] = "";
  }

  env.NODE_ENV = opts.mode === "dev" ? "development" : "production";
  env.PORT = String(opts.port);
  env.HOSTNAME = "127.0.0.1";
  env.APP_BASE_URL = opts.baseUrl;
  env.CLIPFORGE_DATA_DIR = opts.dataDir;
  env.STORAGE_DRIVER = "local";
  env.STORAGE_LOCAL_ROOT = path.join(opts.dataDir, "storage");
  env.ENABLE_DEMO_AUTH = "true";
  env.TRANSCRIPT_PROVIDER = "whisper-local";
  env.AI_ANALYSIS_PROVIDER = "heuristic";
  env.AGENT_PROVIDER = "deterministic";
  env.OLLAMA_BASE_URL = "http://127.0.0.1:9";
  env.ANTIGRAVITY_PYTHON_PATH = "nonexistent-python-e2e";

  if (opts.desktopToken !== undefined) {
    env.CLIPFORGE_DESKTOP_TOKEN = opts.desktopToken;
  }

  if (opts.envOverrides) {
    for (const [key, value] of Object.entries(opts.envOverrides)) {
      env[key] = value;
    }
  }

  return env;
}

export interface ServerLaunchTarget {
  mode: ResolvedServerMode;
  command: string;
  args: string[];
  cwd: string;
}

export function resolveServerLaunchTarget(
  requestedMode?: ServerLaunchMode,
  port = 3000
): ServerLaunchTarget {
  const mode: ServerLaunchMode =
    requestedMode ??
    ((process.env.E2E_SERVER_MODE as ServerLaunchMode | undefined) || "auto");

  const repoRoot = process.cwd();
  const standaloneServer = path.resolve(
    repoRoot,
    ".next",
    "standalone",
    "server.js"
  );
  const standaloneStatic = path.resolve(
    repoRoot,
    ".next",
    "standalone",
    ".next",
    "static"
  );
  const buildIdPath = path.resolve(repoRoot, ".next", "BUILD_ID");

  const hasStandalone =
    fs.existsSync(standaloneServer) && fs.existsSync(standaloneStatic);
  const hasNextBuild = fs.existsSync(buildIdPath);

  if (mode === "standalone" || (mode === "auto" && hasStandalone)) {
    return {
      mode: "standalone",
      command: process.execPath,
      args: [standaloneServer],
      cwd: path.dirname(standaloneServer),
    };
  }

  const nextBin = nodeRequire.resolve("next/dist/bin/next");

  if (mode === "start" || (mode === "auto" && hasNextBuild)) {
    return {
      mode: "start",
      command: process.execPath,
      args: [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
      cwd: repoRoot,
    };
  }

  return {
    mode: "dev",
    command: process.execPath,
    args: [nextBin, "dev", "-H", "127.0.0.1", "-p", String(port)],
    cwd: repoRoot,
  };
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isFinite(pid) || pid <= 0) {
    return;
  }

  if (process.platform === "win32") {
    try {
      await execFileAsync(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 10_000 }
      );
    } catch {
      // Ignore already-exited process errors
    }
    return;
  }

  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Ignore already-exited process errors
  }
}

async function removeDirWithRetry(dirPath: string): Promise<void> {
  if (!fs.existsSync(dirPath)) {
    return;
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

interface HealthCheckPayload {
  status?: string;
  db?: string;
  workerAlive?: boolean;
}

export async function bootIsolatedServer(
  opts: BootServerOptions = {}
): Promise<ServerHandle> {
  const autoCreatedDataDir = !opts.dataDir;
  const dataDir = opts.dataDir
    ? path.resolve(opts.dataDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), "clipforge-e2e-data-"));

  fs.mkdirSync(dataDir, { recursive: true });

  const cleanupDataDirOnStop =
    opts.cleanupDataDirOnStop ?? autoCreatedDataDir;
  const port = await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const target = resolveServerLaunchTarget(opts.mode, port);
  const env = buildSanitizedServerEnv({
    port,
    baseUrl,
    dataDir,
    mode: target.mode,
    desktopToken: opts.desktopToken,
    envOverrides: opts.env,
  });

  const startupTimeoutMs =
    opts.startupTimeoutMs ?? (target.mode === "dev" ? 90_000 : 60_000);

  let stdout = "";
  let stderr = "";
  let childExited = false;
  let exitInfo = "";

  const child: ChildProcess = spawn(target.command, target.args, {
    cwd: target.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const exitPromise = new Promise<void>((resolve) => {
    child.on("exit", (code, signal) => {
      childExited = true;
      exitInfo = `code=${code ?? "null"} signal=${signal ?? "null"}`;
      resolve();
    });
    child.on("error", (err) => {
      childExited = true;
      exitInfo = `error=${err.message}`;
      resolve();
    });
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = appendCapped(stdout, chunk.toString("utf8"));
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = appendCapped(stderr, chunk.toString("utf8"));
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (child.pid && !childExited) {
      await killProcessTree(child.pid);
      await Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    if (cleanupDataDirOnStop) {
      await removeDirWithRetry(dataDir);
    }
  };

  const deadline = Date.now() + startupTimeoutMs;
  const tokenHeader = opts.desktopToken
    ? { "X-ClipForge-Desktop-Token": opts.desktopToken }
    : undefined;

  while (Date.now() < deadline) {
    if (childExited) {
      await stop();
      throw new Error(
        `Isolated ClipForge server (${target.mode}) exited prematurely (${exitInfo}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
      );
    }

    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: tokenHeader,
        signal: AbortSignal.timeout(2500),
      });

      if (opts.allowDegraded) {
        if (res.status === 200 || res.status === 503) {
          const text = await res.text();
          try {
            JSON.parse(text);
            return {
              baseUrl,
              port,
              dataDir,
              pid: child.pid ?? null,
              mode: target.mode,
              logs: {
                getStdout: () => stdout,
                getStderr: () => stderr,
              },
              stop,
            };
          } catch {
            // Wait for valid JSON health response
          }
        }
      } else if (res.ok) {
        const body = (await res.json()) as HealthCheckPayload;
        if (body.db === "connected" && body.workerAlive === true) {
          return {
            baseUrl,
            port,
            dataDir,
            pid: child.pid ?? null,
            mode: target.mode,
            logs: {
              getStdout: () => stdout,
              getStderr: () => stderr,
            },
            stop,
          };
        }
      }
    } catch {
      // Server still booting
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  await stop();
  throw new Error(
    `Timed out after ${startupTimeoutMs}ms waiting for isolated server (${target.mode}) at ${baseUrl}/api/health.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
  );
}
