import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const TARGET_DIR = path.resolve(
  process.cwd(),
  "resources",
  "bin",
  "win-x64",
  "whisper"
);
const TARGET_EXE = path.join(TARGET_DIR, "whisper-cli.exe");

const FALLBACK_URLS = [
  "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-bin-x64.zip",
  "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.5/whisper-bin-x64.zip",
  "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.4/whisper-bin-x64.zip",
];

function isRunnableWhisperExe(exePath) {
  if (!fs.existsSync(exePath)) return false;
  try {
    execFileSync(exePath, ["--help"], {
      cwd: path.dirname(exePath),
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function resolveDownloadUrls() {
  const urls = [];
  if (process.env.CLIPFORGE_WHISPER_ZIP_URL?.trim()) {
    urls.push(process.env.CLIPFORGE_WHISPER_ZIP_URL.trim());
  }

  try {
    const res = await fetch(
      "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest",
      {
        headers: {
          "User-Agent": "ClipForge-Studio-Builder",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (res.ok) {
      const json = await res.json();
      const assets = Array.isArray(json.assets) ? json.assets : [];
      const x64Asset =
        assets.find(
          (a) =>
            typeof a.name === "string" &&
            /whisper-bin-x64\.zip$/i.test(a.name) &&
            typeof a.browser_download_url === "string"
        ) ??
        assets.find(
          (a) =>
            typeof a.name === "string" &&
            /bin.*x64.*\.zip$/i.test(a.name) &&
            !/cublas|blas|vulkan/i.test(a.name) &&
            typeof a.browser_download_url === "string"
        );
      if (x64Asset?.browser_download_url) {
        urls.push(x64Asset.browser_download_url);
      }
    }
  } catch {
    // Fall back to known release URLs
  }

  for (const fallback of FALLBACK_URLS) {
    if (!urls.includes(fallback)) {
      urls.push(fallback);
    }
  }
  return urls;
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { "User-Agent": "ClipForge-Studio-Builder" },
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(destPath, buf);
}

async function collectFilesRecursive(dir) {
  const results = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFilesRecursive(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function main() {
  if (process.platform !== "win32") {
    console.log("Skipping Windows whisper-cli.exe fetch on non-Windows host.");
    return;
  }

  if (isRunnableWhisperExe(TARGET_EXE)) {
    console.log(`whisper-cli.exe already staged and runnable at ${TARGET_EXE}`);
    return;
  }

  const urls = await resolveDownloadUrls();
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-whisper-"));

  try {
    const zipPath = path.join(tmpDir, "whisper-bin-x64.zip");
    const extractDir = path.join(tmpDir, "extracted");
    await fsp.mkdir(extractDir, { recursive: true });

    let downloadedFrom = null;
    let lastError = null;
    for (const url of urls) {
      try {
        console.log(`Fetching whisper.cpp Windows x64 binaries from ${url}...`);
        await downloadFile(url, zipPath);
        downloadedFrom = url;
        break;
      } catch (err) {
        lastError = err;
        console.warn(
          `Failed from ${url}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (!downloadedFrom) {
      throw new Error(
        `Unable to download whisper.cpp Windows x64 binaries: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      );
    }

    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: "inherit", windowsHide: true }
    );

    const files = await collectFilesRecursive(extractDir);
    const cliFile =
      files.find((f) => path.basename(f).toLowerCase() === "whisper-cli.exe") ??
      files.find((f) => path.basename(f).toLowerCase() === "main.exe");

    if (!cliFile) {
      throw new Error("whisper-cli.exe was not found inside downloaded archive.");
    }

    const binDir = path.dirname(cliFile);
    await fsp.mkdir(TARGET_DIR, { recursive: true });

    for (const entry of await fsp.readdir(binDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(".dll") || lower.endsWith(".exe")) {
        const destName =
          lower === "main.exe" ? "whisper-cli.exe" : entry.name;
        await fsp.copyFile(
          path.join(binDir, entry.name),
          path.join(TARGET_DIR, destName)
        );
      }
    }

    if (!isRunnableWhisperExe(TARGET_EXE)) {
      throw new Error(`Extracted ${TARGET_EXE} failed runnable verification.`);
    }

    console.log(`Staged runnable whisper-cli.exe and DLLs in ${TARGET_DIR}`);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
