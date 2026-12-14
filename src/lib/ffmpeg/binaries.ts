import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { getEnv } from "@/lib/env";
import {
  createAbortError,
  killChildProcessTree,
  registerChildProcess,
  spawnSafe,
  spawnSyncSafe,
} from "@/lib/process-registry";

const require = createRequire(import.meta.url);

function isExecutableAvailable(binPath: string): boolean {
  try {
    const res = spawnSyncSafe(binPath, ["-version"], {
      stdio: "ignore",
      timeout: 5000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function getResourceBasePaths(): string[] {
  const candidates: string[] = [];
  const envRes = process.env.CLIPFORGE_RESOURCES_PATH?.trim();
  if (envRes) candidates.push(envRes);
  const procRes = (process as { resourcesPath?: string }).resourcesPath?.trim();
  if (procRes && procRes !== envRes) candidates.push(procRes);
  return candidates;
}

function resolveBundledBinaryPath(baseName: "ffmpeg" | "ffprobe"): string | null {
  const exeName = process.platform === "win32" ? `${baseName}.exe` : baseName;
  for (const resPath of getResourceBasePaths()) {
    const candidates = [
      path.join(resPath, "bin", "win-x64", exeName),
      path.join(resPath, "bin", exeName),
      path.join(resPath, exeName),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function normalizeAsarUnpackedPath(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  if (/app\.asar([\\/])/i.test(rawPath) && !/app\.asar\.unpacked/i.test(rawPath)) {
    const unpacked = rawPath.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
    if (fs.existsSync(/*turbopackIgnore: true*/ unpacked)) {
      return unpacked;
    }
  }
  return fs.existsSync(/*turbopackIgnore: true*/ rawPath) ? rawPath : null;
}

let cachedFfmpegPath: string | null = null;
let cachedFfprobePath: string | null = null;
let cachedWhisperCliPath: string | null | undefined = undefined;

export function resetBinaryPathsCacheForTests(): void {
  cachedFfmpegPath = null;
  cachedFfprobePath = null;
  cachedWhisperCliPath = undefined;
}

export function resolveFfmpegPath(): string {
  if (cachedFfmpegPath) return cachedFfmpegPath;

  const envPath = getEnv().FFMPEG_PATH.trim();
  if (envPath) {
    if (!fs.existsSync(envPath) && !isExecutableAvailable(envPath)) {
      throw new Error(`Configured FFMPEG_PATH does not exist or is not runnable: ${envPath}`);
    }
    cachedFfmpegPath = envPath;
    return cachedFfmpegPath;
  }

  const bundled = resolveBundledBinaryPath("ffmpeg");
  if (bundled) {
    cachedFfmpegPath = bundled;
    return cachedFfmpegPath;
  }

  if (isExecutableAvailable("ffmpeg")) {
    cachedFfmpegPath = "ffmpeg";
    return cachedFfmpegPath;
  }

  try {
    const staticPath = normalizeAsarUnpackedPath(
      require("ffmpeg-static") as string | null
    );
    if (staticPath) {
      cachedFfmpegPath = staticPath;
      return cachedFfmpegPath;
    }
  } catch {
    // Fallback check failed
  }

  throw new Error(
    "FFmpeg binary not found. Install ffmpeg on PATH, set FFMPEG_PATH, or install ffmpeg-static."
  );
}

export function resolveFfprobePath(): string {
  if (cachedFfprobePath) return cachedFfprobePath;

  const envPath = getEnv().FFPROBE_PATH.trim();
  if (envPath) {
    if (!fs.existsSync(envPath) && !isExecutableAvailable(envPath)) {
      throw new Error(`Configured FFPROBE_PATH does not exist or is not runnable: ${envPath}`);
    }
    cachedFfprobePath = envPath;
    return cachedFfprobePath;
  }

  const bundled = resolveBundledBinaryPath("ffprobe");
  if (bundled) {
    cachedFfprobePath = bundled;
    return cachedFfprobePath;
  }

  if (isExecutableAvailable("ffprobe")) {
    cachedFfprobePath = "ffprobe";
    return cachedFfprobePath;
  }

  try {
    const staticMod = require("ffprobe-static") as { path?: string } | null;
    const staticPath = normalizeAsarUnpackedPath(staticMod?.path);
    if (staticPath) {
      cachedFfprobePath = staticPath;
      return cachedFfprobePath;
    }
  } catch {
    // Fallback check failed
  }

  throw new Error(
    "FFprobe binary not found. Install ffprobe on PATH, set FFPROBE_PATH, or install ffprobe-static."
  );
}

function isWhisperCliRunnable(binPath: string): boolean {
  try {
    const res = spawnSyncSafe(binPath, ["--help"], {
      cwd: path.isAbsolute(binPath) ? path.dirname(binPath) : undefined,
      stdio: "ignore",
      timeout: 5000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function resolveWhisperCliPath(): string | null {
  if (cachedWhisperCliPath !== undefined) {
    return cachedWhisperCliPath;
  }

  const envPath =
    process.env.CLIPFORGE_WHISPER_BIN?.trim() ||
    process.env.WHISPER_CLI_PATH?.trim();
  if (envPath) {
    if (fs.existsSync(/*turbopackIgnore: true*/ envPath) && isWhisperCliRunnable(envPath)) {
      cachedWhisperCliPath = envPath;
      return cachedWhisperCliPath;
    }
    if (isWhisperCliRunnable(envPath)) {
      cachedWhisperCliPath = envPath;
      return cachedWhisperCliPath;
    }
    cachedWhisperCliPath = null;
    return null;
  }

  const exeName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const candidatePaths: string[] = [];

  for (const resPath of getResourceBasePaths()) {
    candidatePaths.push(
      path.join(resPath, "bin", "win-x64", "whisper", exeName),
      path.join(resPath, "bin", "whisper", exeName),
      path.join(resPath, "bin", exeName),
      path.join(resPath, exeName)
    );
  }

  candidatePaths.push(
    path.resolve(/*turbopackIgnore: true*/ process.cwd(), "resources", "bin", "win-x64", "whisper", exeName),
    path.resolve(/*turbopackIgnore: true*/ process.cwd(), "resources", "bin", exeName)
  );

  for (const candidate of candidatePaths) {
    if (fs.existsSync(/*turbopackIgnore: true*/ candidate) && isWhisperCliRunnable(candidate)) {
      cachedWhisperCliPath = candidate;
      return cachedWhisperCliPath;
    }
  }

  if (isWhisperCliRunnable(exeName)) {
    cachedWhisperCliPath = exeName;
    return cachedWhisperCliPath;
  }

  cachedWhisperCliPath = null;
  return null;
}

export interface SpawnResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SpawnBufferResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface SpawnProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdinInput?: string | Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
  label?: string;
  jobId?: string;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

function spawnAndCollect<TStdout>(
  bin: string,
  args: string[],
  binaryStdout: boolean,
  options?: SpawnProcessOptions
): Promise<{ code: number; stdout: TStdout; stderr: string }> {
  if (options?.signal?.aborted) {
    return Promise.reject(createAbortError(`Process aborted before launch: ${bin}`));
  }

  return new Promise<{ code: number; stdout: TStdout; stderr: string }>(
    (resolve, reject) => {
      const child = spawnSafe(bin, args, {
        cwd: options?.cwd,
        env: options?.env,
        stdio: [options?.stdinInput !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });

      const stdoutTextChunks: string[] = [];
      const stdoutBufferChunks: Buffer[] = [];
      const stderrChunks: string[] = [];
      let stdoutBuffer = "";
      let stderrBuffer = "";
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const terminateAndReject = async (
        reason: "abort" | "timeout",
        err: Error
      ) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        try {
          await killChildProcessTree(child);
        } finally {
          unregister();
          reject(err);
        }
      };

      const unregister = registerChildProcess(child, {
        label: options?.label ?? path.basename(bin),
        command: bin,
        jobId: options?.jobId,
        signal: options?.signal,
        onAbort: () => {
          void terminateAndReject(
            "abort",
            createAbortError(`Process aborted: ${bin}`)
          );
        },
      });

      if (options?.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          void terminateAndReject(
            "timeout",
            new Error(`Process timed out after ${options.timeoutMs}ms: ${bin}`)
          );
        }, options.timeoutMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }

      if (child.stdout) {
        child.stdout.on("data", (chunk: Buffer) => {
          if (binaryStdout) {
            stdoutBufferChunks.push(chunk);
          } else {
            const text = chunk.toString("utf8");
            stdoutTextChunks.push(text);
            if (options?.onStdoutLine) {
              stdoutBuffer += text;
              const lines = stdoutBuffer.split(/\r?\n/);
              stdoutBuffer = lines.pop() ?? "";
              for (const line of lines) {
                options.onStdoutLine(line);
              }
            }
          }
        });
      }

      if (child.stderr) {
        child.stderr.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stderrChunks.push(text);
          if (options?.onStderrLine) {
            stderrBuffer += text;
            const lines = stderrBuffer.split(/\r?\n/);
            stderrBuffer = lines.pop() ?? "";
            for (const line of lines) {
              options.onStderrLine(line);
            }
          }
        });
      }

      if (options?.stdinInput !== undefined && child.stdin) {
        child.stdin.on("error", () => {
          // Ignore EPIPE when child exits early or is killed
        });
        child.stdin.write(options.stdinInput);
        child.stdin.end();
      }

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        unregister();
        reject(err);
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        unregister();

        if (!binaryStdout && options?.onStdoutLine && stdoutBuffer.trim()) {
          options.onStdoutLine(stdoutBuffer);
        }
        if (options?.onStderrLine && stderrBuffer.trim()) {
          options.onStderrLine(stderrBuffer);
        }

        const stdout = (
          binaryStdout
            ? Buffer.concat(stdoutBufferChunks)
            : stdoutTextChunks.join("")
        ) as TStdout;

        resolve({
          code: code ?? -1,
          stdout,
          stderr: stderrChunks.join(""),
        });
      });
    }
  );
}

export async function runSpawnedProcess(
  bin: string,
  args: string[],
  options?: SpawnProcessOptions
): Promise<SpawnResult> {
  return spawnAndCollect<string>(bin, args, false, options);
}

export async function runSpawnedBufferProcess(
  bin: string,
  args: string[],
  options?: Omit<SpawnProcessOptions, "onStdoutLine">
): Promise<SpawnBufferResult> {
  return spawnAndCollect<Buffer>(bin, args, true, options);
}
