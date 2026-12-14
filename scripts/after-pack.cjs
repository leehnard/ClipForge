/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const projectDir = context.packager.projectDir;
  const srcNodeModules = path.join(projectDir, "dist-standalone", "node_modules");
  const destNodeModules = path.join(
    context.appOutDir,
    "resources",
    "standalone",
    "node_modules"
  );

  if (!fs.existsSync(srcNodeModules)) {
    throw new Error(`Missing staged node_modules at ${srcNodeModules}`);
  }

  await fsp.rm(destNodeModules, { recursive: true, force: true });
  await fsp.mkdir(destNodeModules, { recursive: true });
  await fsp.cp(srcNodeModules, destNodeModules, {
    recursive: true,
    force: true,
    dereference: true,
  });

  const engineDll = path.join(
    destNodeModules,
    ".prisma",
    "client",
    "query_engine-windows.dll.node"
  );
  if (context.electronPlatformName === "win32" && !fs.existsSync(engineDll)) {
    throw new Error(
      `Missing Prisma Windows query engine afterPack at ${engineDll}`
    );
  }
};
