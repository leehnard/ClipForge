import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT_DIR = process.cwd();

async function copyDirClean(src, dest) {
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  await fsp.cp(src, dest, { recursive: true, force: true, dereference: true });
}

function findServerJsDir(dir) {
  const direct = path.join(dir, "server.js");
  if (fs.existsSync(direct)) return dir;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === ".next") {
      continue;
    }
    const found = findServerJsDir(path.join(dir, entry.name));
    if (found) return found;
  }
  return null;
}

async function stageMediaBinaries() {
  const binDir = path.join(ROOT_DIR, "resources", "bin", "win-x64");
  await fsp.mkdir(binDir, { recursive: true });

  const ffmpegStatic = require("ffmpeg-static");
  if (typeof ffmpegStatic !== "string" || !fs.existsSync(ffmpegStatic)) {
    throw new Error("ffmpeg-static binary not found.");
  }
  await fsp.copyFile(ffmpegStatic, path.join(binDir, "ffmpeg.exe"));

  const ffprobeStatic = require("ffprobe-static");
  const ffprobePath = ffprobeStatic?.path;
  if (typeof ffprobePath !== "string" || !fs.existsSync(ffprobePath)) {
    throw new Error("ffprobe-static binary not found.");
  }
  await fsp.copyFile(ffprobePath, path.join(binDir, "ffprobe.exe"));

  execFileSync(process.execPath, [path.join(ROOT_DIR, "scripts", "fetch-whisper-bin.mjs")], {
    stdio: "inherit",
  });

  console.log(`Staged ffmpeg.exe, ffprobe.exe, and whisper-cli.exe under ${binDir}`);
}

async function stageNextStandalone() {
  const rawStandalone = path.join(ROOT_DIR, ".next", "standalone");
  if (!fs.existsSync(rawStandalone)) {
    throw new Error(
      "Missing .next/standalone output. Run `npm run build` before preparing desktop resources."
    );
  }

  const serverRoot = findServerJsDir(rawStandalone);
  if (!serverRoot) {
    throw new Error(`Could not locate server.js inside ${rawStandalone}`);
  }

  const destStandalone = path.join(ROOT_DIR, "dist-standalone");
  await copyDirClean(serverRoot, destStandalone);

  for (const envName of [".env", ".env.local", ".env.production", ".env.development"]) {
    await fsp.rm(path.join(destStandalone, envName), { force: true });
  }

  // Strip workspace/dev directories and duplicate media binaries (already bundled in resources/bin/win-x64)
  for (const extraDir of [
    "storage",
    "resources",
    ".clipforge-data",
    "tests",
    "e2e",
    "playwright-report",
    "release",
    "docker",
    "docs",
    path.join("node_modules", "ffmpeg-static"),
    path.join("node_modules", "ffprobe-static"),
    path.join("node_modules", ".cache"),
  ]) {
    await fsp.rm(path.join(destStandalone, extraDir), { recursive: true, force: true });
  }

  const nextNodeModules = path.join(destStandalone, ".next", "node_modules");
  if (fs.existsSync(nextNodeModules)) {
    for (const entry of await fsp.readdir(nextNodeModules)) {
      if (
        entry.startsWith("ffmpeg-static") ||
        entry.startsWith("ffprobe-static")
      ) {
        await fsp.rm(path.join(nextNodeModules, entry), {
          recursive: true,
          force: true,
        });
      }
    }
  }

  const staticSrc = path.join(ROOT_DIR, ".next", "static");
  if (fs.existsSync(staticSrc)) {
    await copyDirClean(
      staticSrc,
      path.join(destStandalone, ".next", "static")
    );
  }

  const publicSrc = path.join(ROOT_DIR, "public");
  if (fs.existsSync(publicSrc)) {
    await copyDirClean(publicSrc, path.join(destStandalone, "public"));
  }

  // Ensure Prisma Windows x64 client & query_engine-windows.dll.node are present
  const prismaGeneratedSrc = path.join(ROOT_DIR, "node_modules", ".prisma", "client");
  const prismaGeneratedDest = path.join(
    destStandalone,
    "node_modules",
    ".prisma",
    "client"
  );
  if (fs.existsSync(prismaGeneratedSrc)) {
    await copyDirClean(prismaGeneratedSrc, prismaGeneratedDest);
  }

  const prismaPkgSrc = path.join(ROOT_DIR, "node_modules", "@prisma", "client");
  const prismaPkgDest = path.join(
    destStandalone,
    "node_modules",
    "@prisma",
    "client"
  );
  if (fs.existsSync(prismaPkgSrc)) {
    await copyDirClean(prismaPkgSrc, prismaPkgDest);
  }

  // Verify Windows query engine exists
  const engineDll = path.join(
    prismaGeneratedDest,
    "query_engine-windows.dll.node"
  );
  if (process.platform === "win32" && !fs.existsSync(engineDll)) {
    throw new Error(`Missing Prisma Windows query engine: ${engineDll}`);
  }

  console.log(`Staged Next.js standalone server into ${destStandalone}`);
}

async function main() {
  await execFileSync(
    process.execPath,
    [path.join(ROOT_DIR, "scripts", "generate-icon.mjs")],
    { stdio: "inherit" }
  );
  await stageMediaBinaries();
  await stageNextStandalone();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
