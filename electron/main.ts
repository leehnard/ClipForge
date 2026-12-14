import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  safeStorage,
  session,
  shell,
} from "electron";

interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_MAX_FILES = 3;

let mainWindow: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;
let safeStorageServer: http.Server | null = null;
let serverBaseUrl = "";
let desktopToken = "";
let isQuitting = false;

function resolveDesktopDataDir(): string {
  const override = process.env.CLIPFORGE_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA?.trim() ||
      path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "ClipForge");
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "ClipForge"
    );
  }
  return path.join(os.homedir(), ".config", "ClipForge");
}

function getDesktopPaths() {
  const dataDir = resolveDesktopDataDir();
  const configDir = path.join(dataDir, "config");
  const logsDir = path.join(dataDir, "logs");
  const dbDir = path.join(dataDir, "db");
  const storageDir = path.join(dataDir, "storage");
  const whisperModelsDir = path.join(dataDir, "models", "whisper");
  const defaultExportDir = path.join(os.homedir(), "Videos", "ClipForge");

  for (const dir of [
    dataDir,
    configDir,
    logsDir,
    dbDir,
    storageDir,
    whisperModelsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    dataDir,
    configDir,
    logsDir,
    logFile: path.join(logsDir, "clipforge.log"),
    windowStateFile: path.join(configDir, "window-state.json"),
    defaultExportDir,
  };
}

function rotateLogIfNeeded(logFile: string): void {
  try {
    if (!fs.existsSync(logFile)) return;
    const stat = fs.statSync(logFile);
    if (stat.size < LOG_MAX_BYTES) return;
    for (let i = LOG_MAX_FILES; i >= 1; i -= 1) {
      const src = i === 1 ? logFile : `${logFile}.${i - 1}`;
      const dst = `${logFile}.${i}`;
      if (fs.existsSync(src)) {
        if (i === LOG_MAX_FILES && fs.existsSync(dst)) {
          fs.rmSync(dst, { force: true });
        }
        fs.renameSync(src, dst);
      }
    }
  } catch {
    // Ignore log rotation failures
  }
}

function writeDesktopLog(
  level: "info" | "warn" | "error",
  event: string,
  extra?: Record<string, unknown>
): void {
  try {
    const { logFile } = getDesktopPaths();
    rotateLogIfNeeded(logFile);
    const payload = {
      timestamp: new Date().toISOString(),
      level,
      service: "electron-main",
      event,
      ...(extra ?? {}),
    };
    fs.appendFileSync(logFile, `${JSON.stringify(payload)}\n`, "utf8");
  } catch {
    // Ignore logging errors
  }
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to bind ephemeral port.")));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function startSafeStorageBridge(token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      const headerToken = req.headers["x-clipforge-desktop-token"];
      if (typeof headerToken !== "string" || headerToken !== token) {
        res.statusCode = 401;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      if (req.method !== "POST") {
        res.statusCode = 405;
        res.end();
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          const body = JSON.parse(
            Buffer.concat(chunks).toString("utf8") || "{}"
          ) as { plaintext?: string; ciphertext?: string };
          res.setHeader("Content-Type", "application/json");

          if (!safeStorage.isEncryptionAvailable()) {
            res.statusCode = 503;
            res.end(JSON.stringify({ error: "safeStorage unavailable" }));
            return;
          }

          if (req.url === "/encrypt") {
            if (typeof body.plaintext !== "string") {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Missing plaintext" }));
              return;
            }
            const enc = safeStorage.encryptString(body.plaintext);
            res.statusCode = 200;
            res.end(JSON.stringify({ ciphertext: enc.toString("base64") }));
            return;
          }

          if (req.url === "/decrypt") {
            if (typeof body.ciphertext !== "string") {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Missing ciphertext" }));
              return;
            }
            const plain = safeStorage.decryptString(
              Buffer.from(body.ciphertext, "base64")
            );
            res.statusCode = 200;
            res.end(JSON.stringify({ plaintext: plain }));
            return;
          }

          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Not found" }));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid safeStorage request" }));
        }
      });
    });

    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      safeStorageServer = srv;
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Invalid safeStorage bridge address."));
        return;
      }
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function resolveStandaloneServerEntry(): {
  serverJs: string;
  resourcesPath: string;
} {
  const candidates: Array<{ serverJs: string; resourcesPath: string }> = [];

  if (app.isPackaged) {
    const resPath = process.resourcesPath;
    candidates.push(
      {
        serverJs: path.join(resPath, "standalone", "server.js"),
        resourcesPath: resPath,
      },
      {
        serverJs: path.join(resPath, "app.asar.unpacked", "dist-standalone", "server.js"),
        resourcesPath: resPath,
      }
    );
  } else {
    const rootDir = path.resolve(__dirname, "..");
    candidates.push(
      {
        serverJs: path.join(rootDir, "dist-standalone", "server.js"),
        resourcesPath: path.join(rootDir, "resources"),
      },
      {
        serverJs: path.join(rootDir, ".next", "standalone", "server.js"),
        resourcesPath: path.join(rootDir, "resources"),
      }
    );
  }

  for (const item of candidates) {
    if (fs.existsSync(item.serverJs)) {
      return item;
    }
  }

  throw new Error(
    `ClipForge standalone server.js not found. Checked: ${candidates.map((c) => c.serverJs).join(", ")}`
  );
}

async function waitForServerHealth(
  baseUrl: string,
  timeoutMs = 45_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok || res.status === 503) {
        const json = (await res.json()) as { db?: string };
        if (json.db === "connected") {
          return;
        }
      }
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ClipForge server at ${baseUrl}`);
}

function killServerProcessTree(): void {
  if (!serverProcess || !serverProcess.pid) {
    serverProcess = null;
    return;
  }
  const pid = serverProcess.pid;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 5000,
      });
    } else {
      serverProcess.kill("SIGKILL");
    }
  } catch {
    try {
      serverProcess.kill();
    } catch {
      // Already exited
    }
  } finally {
    serverProcess = null;
  }
}

function loadWindowBounds(): WindowBoundsState {
  const { windowStateFile } = getDesktopPaths();
  try {
    if (fs.existsSync(windowStateFile)) {
      const parsed = JSON.parse(
        fs.readFileSync(windowStateFile, "utf8")
      ) as Partial<WindowBoundsState>;
      if (
        typeof parsed.width === "number" &&
        typeof parsed.height === "number" &&
        parsed.width >= 640 &&
        parsed.height >= 480
      ) {
        return {
          width: parsed.width,
          height: parsed.height,
          x: typeof parsed.x === "number" ? parsed.x : undefined,
          y: typeof parsed.y === "number" ? parsed.y : undefined,
          isMaximized: Boolean(parsed.isMaximized),
        };
      }
    }
  } catch {
    // Ignore corrupt window bounds
  }
  return { width: 1400, height: 900 };
}

function saveWindowBounds(win: BrowserWindow): void {
  try {
    const { windowStateFile } = getDesktopPaths();
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const payload: WindowBoundsState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    };
    fs.writeFileSync(windowStateFile, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // Ignore bounds save errors
  }
}

function getSplashHtmlDataUrl(): string {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>ClipForge Studio</title>
<style>
  html, body { margin: 0; height: 100%; background: #0b0e14; color: #f8fafc; font-family: "Segoe UI", system-ui, sans-serif; display: flex; align-items: center; justify-content: center; }
  .card { text-align: center; max-width: 360px; padding: 32px; }
  .badge { width: 56px; height: 56px; border-radius: 14px; background: linear-gradient(135deg, #4f46e5, #7c3aed); margin: 0 auto 18px; display: flex; align-items: center; justify-content: center; font-size: 24px; font-weight: 700; box-shadow: 0 12px 30px rgba(79, 70, 229, 0.35); }
  h1 { font-size: 20px; margin: 0 0 8px; font-weight: 700; }
  p { font-size: 13px; color: #94a3b8; margin: 0; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">CF</div>
    <h1>ClipForge Studio</h1>
    <p>Starting local SQLite database &amp; AI studio worker...</p>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function resolveDownloadHeaders(urlStr: string): Promise<Record<string, string>> {
  if (
    desktopToken &&
    serverBaseUrl &&
    urlStr.startsWith(serverBaseUrl)
  ) {
    return { "X-ClipForge-Desktop-Token": desktopToken };
  }
  return {};
}

async function downloadHttpToLocalFile(
  urlInput: string,
  targetPath: string
): Promise<{ ok: boolean; bytesWritten?: number; error?: string }> {
  const fullUrl = urlInput.startsWith("/")
    ? `${serverBaseUrl}${urlInput}`
    : urlInput;
  const resolvedTarget = path.resolve(targetPath);
  const tmpTarget = `${resolvedTarget}.${process.pid}.tmp`;

  try {
    await fsp.mkdir(path.dirname(resolvedTarget), { recursive: true });
    const headers = await resolveDownloadHeaders(fullUrl);
    const res = await fetch(fullUrl, { headers });
    if (!res.ok || !res.body) {
      return { ok: false, error: `Download failed (HTTP ${res.status}).` };
    }

    const handle = await fsp.open(tmpTarget, "w");
    let bytesWritten = 0;
    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await handle.write(
            Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          );
          bytesWritten += value.byteLength;
        }
      }
    } finally {
      await handle.close();
    }

    await fsp.rename(tmpTarget, resolvedTarget);
    return { ok: true, bytesWritten };
  } catch (err) {
    await fsp.rm(tmpTarget, { force: true }).catch(() => undefined);
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Download failed.",
    };
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("clipforge:open-video-dialog", async () => {
    const win = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const res = await dialog.showOpenDialog(win!, {
      title: "Select Local Video File",
      properties: ["openFile"],
      filters: [
        {
          name: "Video Files",
          extensions: ["mp4", "mov", "mkv", "webm"],
        },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = res.filePaths[0];
    const stat = await fsp.stat(filePath).catch(() => null);
    return {
      canceled: false,
      filePath,
      fileName: path.basename(filePath),
      sizeBytes: stat?.size,
    };
  });

  ipcMain.handle("clipforge:open-subtitle-dialog", async () => {
    const win = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const res = await dialog.showOpenDialog(win!, {
      title: "Select Subtitle Sidecar",
      properties: ["openFile"],
      filters: [{ name: "Subtitles", extensions: ["srt", "vtt"] }],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = res.filePaths[0];
    return {
      canceled: false,
      filePath,
      fileName: path.basename(filePath),
    };
  });

  ipcMain.handle(
    "clipforge:save-file-dialog",
    async (
      _evt,
      opts: {
        defaultName: string;
        filters?: Array<{ name: string; extensions: string[] }>;
      }
    ) => {
      const { defaultExportDir } = getDesktopPaths();
      await fsp.mkdir(defaultExportDir, { recursive: true }).catch(() => undefined);
      const win = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
      const res = await dialog.showSaveDialog(win!, {
        title: "Save Rendered Clip",
        defaultPath: path.join(defaultExportDir, opts.defaultName || "clip.mp4"),
        filters: opts.filters ?? [{ name: "MP4 Video", extensions: ["mp4"] }],
      });
      if (res.canceled || !res.filePath) {
        return { canceled: true };
      }
      return { canceled: false, filePath: res.filePath };
    }
  );

  ipcMain.handle(
    "clipforge:choose-folder-dialog",
    async (_evt, opts?: { title?: string; defaultPath?: string }) => {
      const { defaultExportDir } = getDesktopPaths();
      const win = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
      const res = await dialog.showOpenDialog(win!, {
        title: opts?.title ?? "Choose Folder",
        defaultPath: opts?.defaultPath ?? defaultExportDir,
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return { canceled: true };
      }
      return { canceled: false, folderPath: res.filePaths[0] };
    }
  );

  ipcMain.handle(
    "clipforge:download-to-file",
    async (_evt, opts: { url: string; targetPath: string }) => {
      return downloadHttpToLocalFile(opts.url, opts.targetPath);
    }
  );

  ipcMain.handle(
    "clipforge:export-files-to-folder",
    async (
      _evt,
      opts: {
        items: Array<{ url: string; filename: string }>;
        folderPath: string;
      }
    ) => {
      let exported = 0;
      const failed: string[] = [];
      for (const item of opts.items) {
        const safeName = path.basename(item.filename || "clip.mp4");
        const dest = path.join(opts.folderPath, safeName);
        const dl = await downloadHttpToLocalFile(item.url, dest);
        if (dl.ok) exported += 1;
        else failed.push(safeName);
      }
      return { exported, failed };
    }
  );

  ipcMain.handle(
    "clipforge:reveal-in-explorer",
    async (_evt, targetPath: string) => {
      try {
        const resolved = path.resolve(targetPath);
        if (fs.existsSync(resolved)) {
          const stat = fs.statSync(resolved);
          if (stat.isFile()) {
            shell.showItemInFolder(resolved);
            return true;
          }
          await shell.openPath(resolved);
          return true;
        }
        const parent = path.dirname(resolved);
        if (fs.existsSync(parent)) {
          await shell.openPath(parent);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle("clipforge:open-logs-folder", async () => {
    const { logsDir } = getDesktopPaths();
    await fsp.mkdir(logsDir, { recursive: true });
    const result = await shell.openPath(logsDir);
    return result === "";
  });

  ipcMain.handle("clipforge:get-app-info", async () => {
    const paths = getDesktopPaths();
    return {
      version: app.getVersion(),
      dataDir: paths.dataDir,
      logsDir: paths.logsDir,
      defaultExportDir: paths.defaultExportDir,
      platform: process.platform,
    };
  });

  ipcMain.on(
    "clipforge:set-taskbar-progress",
    (_evt, progress: number | null) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (progress === null || !Number.isFinite(progress)) {
        mainWindow.setProgressBar(-1);
      } else {
        mainWindow.setProgressBar(Math.max(0, Math.min(1, progress)));
      }
    }
  );

  ipcMain.on(
    "clipforge:notify",
    (_evt, payload: { title?: string; body?: string }) => {
      if (!Notification.isSupported()) return;
      const title = payload?.title || "ClipForge Studio";
      const body = payload?.body || "";
      new Notification({ title, body }).show();
    }
  );
}

async function bootBackendAndWindow(): Promise<void> {
  const paths = getDesktopPaths();
  desktopToken =
    process.env.CLIPFORGE_DESKTOP_TOKEN?.trim() ||
    crypto.randomBytes(32).toString("hex");

  const safeStorageUrl = await startSafeStorageBridge(desktopToken);

  const devUrl = process.env.CLIPFORGE_ELECTRON_DEV_URL?.trim();
  if (devUrl) {
    serverBaseUrl = devUrl.replace(/\/+$/, "");
  } else {
    const port = await findFreePort();
    serverBaseUrl = `http://127.0.0.1:${port}`;
    const { serverJs, resourcesPath } = resolveStandaloneServerEntry();

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      APP_BASE_URL: serverBaseUrl,
      CLIPFORGE_DESKTOP: "1",
      CLIPFORGE_DATA_DIR: paths.dataDir,
      DATABASE_URL: `file:${path.join(paths.dataDir, "db", "clipforge.db").replace(/\\/g, "/")}`,
      CLIPFORGE_RESOURCES_PATH: resourcesPath,
      CLIPFORGE_DESKTOP_TOKEN: desktopToken,
      CLIPFORGE_SAFE_STORAGE_URL: safeStorageUrl,
    };

    writeDesktopLog("info", "standalone.spawning", {
      port,
      dataDir: paths.dataDir,
    });

    serverProcess = spawn(process.execPath, [serverJs], {
      cwd: path.dirname(serverJs),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    serverProcess.stdout?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) writeDesktopLog("info", "standalone.stdout", { msg: msg.slice(0, 500) });
    });
    serverProcess.stderr?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) writeDesktopLog("warn", "standalone.stderr", { msg: msg.slice(0, 500) });
    });
    serverProcess.on("exit", (code) => {
      if (!isQuitting) {
        writeDesktopLog("error", "standalone.exited_unexpectedly", { code });
      }
    });
  }

  // Inject internal desktop token only for requests targeting our loopback Next.js server
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${serverBaseUrl}/*`] },
    (details, callback) => {
      const nextHeaders = {
        ...details.requestHeaders,
        "X-ClipForge-Desktop-Token": desktopToken,
      };
      callback({ requestHeaders: nextHeaders });
    }
  );

  const bounds = loadWindowBounds();
  const preloadPath = path.join(__dirname, "preload.js");
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icon.ico")
    : path.resolve(__dirname, "..", "assets", "icon.ico");

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 1024,
    minHeight: 680,
    title: "ClipForge Studio",
    backgroundColor: "#0b0e14",
    show: false,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (bounds.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("close", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowBounds(mainWindow);
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  await mainWindow.loadURL(getSplashHtmlDataUrl());
  await waitForServerHealth(serverBaseUrl);
  writeDesktopLog("info", "standalone.healthy", { url: serverBaseUrl });

  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`${serverBaseUrl}/`);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    try {
      await bootBackendAndWindow();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      writeDesktopLog("error", "app.boot_failed", { error: msg });
      dialog.showErrorBox("ClipForge Startup Error", msg);
      isQuitting = true;
      killServerProcessTree();
      app.quit();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    isQuitting = true;
    if (safeStorageServer) {
      try {
        safeStorageServer.close();
      } catch {
        // Ignore close error
      }
      safeStorageServer = null;
    }
    killServerProcessTree();
  });
}
