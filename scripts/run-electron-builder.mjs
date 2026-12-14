import { spawnSync } from "node:child_process";
import path from "node:path";

// Keep bundled 32-bit 7za.exe well below its ~2GB virtual-memory limit on large extraResources.
const env = {
  ...process.env,
  ELECTRON_BUILDER_COMPRESSION_LEVEL:
    process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ?? "5",
};

const cliJs = path.resolve(
  "node_modules",
  "electron-builder",
  "cli.js"
);
const result = spawnSync(process.execPath, [cliJs, ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});

process.exit(result.status ?? 1);
