"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_child_process_1 = require("node:child_process");
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const promises_1 = __importDefault(require("node:fs/promises"));
const node_http_1 = __importDefault(require("node:http"));
const node_net_1 = __importDefault(require("node:net"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const electron_1 = require("electron");
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_MAX_FILES = 3;
let mainWindow = null;
let serverProcess = null;
let safeStorageServer = null;
let serverBaseUrl = "";
let desktopToken = "";
let isQuitting = false;
function resolveDesktopDataDir() {
    const override = process.env.CLIPFORGE_DATA_DIR?.trim();
    if (override) {
        return node_path_1.default.resolve(override);
    }
    if (process.platform === "win32") {
        const appData = process.env.APPDATA?.trim() ||
            node_path_1.default.join(node_os_1.default.homedir(), "AppData", "Roaming");
        return node_path_1.default.join(appData, "ClipForge");
    }
    if (process.platform === "darwin") {
        return node_path_1.default.join(node_os_1.default.homedir(), "Library", "Application Support", "ClipForge");
    }
    return node_path_1.default.join(node_os_1.default.homedir(), ".config", "ClipForge");
}
function getDesktopPaths() {
    const dataDir = resolveDesktopDataDir();
    const configDir = node_path_1.default.join(dataDir, "config");
    const logsDir = node_path_1.default.join(dataDir, "logs");
    const dbDir = node_path_1.default.join(dataDir, "db");
    const storageDir = node_path_1.default.join(dataDir, "storage");
    const whisperModelsDir = node_path_1.default.join(dataDir, "models", "whisper");
    const defaultExportDir = node_path_1.default.join(node_os_1.default.homedir(), "Videos", "ClipForge");
    for (const dir of [
        dataDir,
        configDir,
        logsDir,
        dbDir,
        storageDir,
        whisperModelsDir,
    ]) {
        node_fs_1.default.mkdirSync(dir, { recursive: true });
    }
    return {
        dataDir,
        configDir,
        logsDir,
        logFile: node_path_1.default.join(logsDir, "clipforge.log"),
        windowStateFile: node_path_1.default.join(configDir, "window-state.json"),
        defaultExportDir,
    };
}
function rotateLogIfNeeded(logFile) {
    try {
        if (!node_fs_1.default.existsSync(logFile))
            return;
        const stat = node_fs_1.default.statSync(logFile);
        if (stat.size < LOG_MAX_BYTES)
            return;
        for (let i = LOG_MAX_FILES; i >= 1; i -= 1) {
            const src = i === 1 ? logFile : `${logFile}.${i - 1}`;
            const dst = `${logFile}.${i}`;
            if (node_fs_1.default.existsSync(src)) {
                if (i === LOG_MAX_FILES && node_fs_1.default.existsSync(dst)) {
                    node_fs_1.default.rmSync(dst, { force: true });
                }
                node_fs_1.default.renameSync(src, dst);
            }
        }
    }
    catch {
        // Ignore log rotation failures
    }
}
function writeDesktopLog(level, event, extra) {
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
        node_fs_1.default.appendFileSync(logFile, `${JSON.stringify(payload)}\n`, "utf8");
    }
    catch {
        // Ignore logging errors
    }
}
function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = node_net_1.default.createServer();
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
                if (err)
                    reject(err);
                else
                    resolve(port);
            });
        });
    });
}
function startSafeStorageBridge(token) {
    return new Promise((resolve, reject) => {
        const srv = node_http_1.default.createServer(async (req, res) => {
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
            const chunks = [];
            req.on("data", (chunk) => chunks.push(chunk));
            req.on("end", () => {
                try {
                    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
                    res.setHeader("Content-Type", "application/json");
                    if (!electron_1.safeStorage.isEncryptionAvailable()) {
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
                        const enc = electron_1.safeStorage.encryptString(body.plaintext);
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
                        const plain = electron_1.safeStorage.decryptString(Buffer.from(body.ciphertext, "base64"));
                        res.statusCode = 200;
                        res.end(JSON.stringify({ plaintext: plain }));
                        return;
                    }
                    res.statusCode = 404;
                    res.end(JSON.stringify({ error: "Not found" }));
                }
                catch {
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
function resolveStandaloneServerEntry() {
    const candidates = [];
    if (electron_1.app.isPackaged) {
        const resPath = process.resourcesPath;
        candidates.push({
            serverJs: node_path_1.default.join(resPath, "standalone", "server.js"),
            resourcesPath: resPath,
        }, {
            serverJs: node_path_1.default.join(resPath, "app.asar.unpacked", "dist-standalone", "server.js"),
            resourcesPath: resPath,
        });
    }
    else {
        const rootDir = node_path_1.default.resolve(__dirname, "..");
        candidates.push({
            serverJs: node_path_1.default.join(rootDir, "dist-standalone", "server.js"),
            resourcesPath: node_path_1.default.join(rootDir, "resources"),
        }, {
            serverJs: node_path_1.default.join(rootDir, ".next", "standalone", "server.js"),
            resourcesPath: node_path_1.default.join(rootDir, "resources"),
        });
    }
    for (const item of candidates) {
        if (node_fs_1.default.existsSync(item.serverJs)) {
            return item;
        }
    }
    throw new Error(`ClipForge standalone server.js not found. Checked: ${candidates.map((c) => c.serverJs).join(", ")}`);
}
async function waitForServerHealth(baseUrl, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/health`, {
                signal: AbortSignal.timeout(2000),
            });
            if (res.ok || res.status === 503) {
                const json = (await res.json());
                if (json.db === "connected") {
                    return;
                }
            }
        }
        catch {
            // Server still booting
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting for ClipForge server at ${baseUrl}`);
}
function killServerProcessTree() {
    if (!serverProcess || !serverProcess.pid) {
        serverProcess = null;
        return;
    }
    const pid = serverProcess.pid;
    try {
        if (process.platform === "win32") {
            (0, node_child_process_1.execFileSync)("taskkill", ["/PID", String(pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
                timeout: 5000,
            });
        }
        else {
            serverProcess.kill("SIGKILL");
        }
    }
    catch {
        try {
            serverProcess.kill();
        }
        catch {
            // Already exited
        }
    }
    finally {
        serverProcess = null;
    }
}
function loadWindowBounds() {
    const { windowStateFile } = getDesktopPaths();
    try {
        if (node_fs_1.default.existsSync(windowStateFile)) {
            const parsed = JSON.parse(node_fs_1.default.readFileSync(windowStateFile, "utf8"));
            if (typeof parsed.width === "number" &&
                typeof parsed.height === "number" &&
                parsed.width >= 640 &&
                parsed.height >= 480) {
                return {
                    width: parsed.width,
                    height: parsed.height,
                    x: typeof parsed.x === "number" ? parsed.x : undefined,
                    y: typeof parsed.y === "number" ? parsed.y : undefined,
                    isMaximized: Boolean(parsed.isMaximized),
                };
            }
        }
    }
    catch {
        // Ignore corrupt window bounds
    }
    return { width: 1400, height: 900 };
}
function saveWindowBounds(win) {
    try {
        const { windowStateFile } = getDesktopPaths();
        const isMaximized = win.isMaximized();
        const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
        const payload = {
            width: bounds.width,
            height: bounds.height,
            x: bounds.x,
            y: bounds.y,
            isMaximized,
        };
        node_fs_1.default.writeFileSync(windowStateFile, JSON.stringify(payload, null, 2), "utf8");
    }
    catch {
        // Ignore bounds save errors
    }
}
function getSplashHtmlDataUrl() {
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
async function resolveDownloadHeaders(urlStr) {
    if (desktopToken &&
        serverBaseUrl &&
        urlStr.startsWith(serverBaseUrl)) {
        return { "X-ClipForge-Desktop-Token": desktopToken };
    }
    return {};
}
async function downloadHttpToLocalFile(urlInput, targetPath) {
    const fullUrl = urlInput.startsWith("/")
        ? `${serverBaseUrl}${urlInput}`
        : urlInput;
    const resolvedTarget = node_path_1.default.resolve(targetPath);
    const tmpTarget = `${resolvedTarget}.${process.pid}.tmp`;
    try {
        await promises_1.default.mkdir(node_path_1.default.dirname(resolvedTarget), { recursive: true });
        const headers = await resolveDownloadHeaders(fullUrl);
        const res = await fetch(fullUrl, { headers });
        if (!res.ok || !res.body) {
            return { ok: false, error: `Download failed (HTTP ${res.status}).` };
        }
        const handle = await promises_1.default.open(tmpTarget, "w");
        let bytesWritten = 0;
        try {
            const reader = res.body.getReader();
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (value && value.byteLength > 0) {
                    await handle.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
                    bytesWritten += value.byteLength;
                }
            }
        }
        finally {
            await handle.close();
        }
        await promises_1.default.rename(tmpTarget, resolvedTarget);
        return { ok: true, bytesWritten };
    }
    catch (err) {
        await promises_1.default.rm(tmpTarget, { force: true }).catch(() => undefined);
        return {
            ok: false,
            error: err instanceof Error ? err.message : "Download failed.",
        };
    }
}
function registerIpcHandlers() {
    electron_1.ipcMain.handle("clipforge:open-video-dialog", async () => {
        const win = mainWindow ?? electron_1.BrowserWindow.getFocusedWindow() ?? undefined;
        const res = await electron_1.dialog.showOpenDialog(win, {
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
        const stat = await promises_1.default.stat(filePath).catch(() => null);
        return {
            canceled: false,
            filePath,
            fileName: node_path_1.default.basename(filePath),
            sizeBytes: stat?.size,
        };
    });
    electron_1.ipcMain.handle("clipforge:open-subtitle-dialog", async () => {
        const win = mainWindow ?? electron_1.BrowserWindow.getFocusedWindow() ?? undefined;
        const res = await electron_1.dialog.showOpenDialog(win, {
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
            fileName: node_path_1.default.basename(filePath),
        };
    });
    electron_1.ipcMain.handle("clipforge:save-file-dialog", async (_evt, opts) => {
        const { defaultExportDir } = getDesktopPaths();
        await promises_1.default.mkdir(defaultExportDir, { recursive: true }).catch(() => undefined);
        const win = mainWindow ?? electron_1.BrowserWindow.getFocusedWindow() ?? undefined;
        const res = await electron_1.dialog.showSaveDialog(win, {
            title: "Save Rendered Clip",
            defaultPath: node_path_1.default.join(defaultExportDir, opts.defaultName || "clip.mp4"),
            filters: opts.filters ?? [{ name: "MP4 Video", extensions: ["mp4"] }],
        });
        if (res.canceled || !res.filePath) {
            return { canceled: true };
        }
        return { canceled: false, filePath: res.filePath };
    });
    electron_1.ipcMain.handle("clipforge:choose-folder-dialog", async (_evt, opts) => {
        const { defaultExportDir } = getDesktopPaths();
        const win = mainWindow ?? electron_1.BrowserWindow.getFocusedWindow() ?? undefined;
        const res = await electron_1.dialog.showOpenDialog(win, {
            title: opts?.title ?? "Choose Folder",
            defaultPath: opts?.defaultPath ?? defaultExportDir,
            properties: ["openDirectory", "createDirectory"],
        });
        if (res.canceled || res.filePaths.length === 0) {
            return { canceled: true };
        }
        return { canceled: false, folderPath: res.filePaths[0] };
    });
    electron_1.ipcMain.handle("clipforge:download-to-file", async (_evt, opts) => {
        return downloadHttpToLocalFile(opts.url, opts.targetPath);
    });
    electron_1.ipcMain.handle("clipforge:export-files-to-folder", async (_evt, opts) => {
        let exported = 0;
        const failed = [];
        for (const item of opts.items) {
            const safeName = node_path_1.default.basename(item.filename || "clip.mp4");
            const dest = node_path_1.default.join(opts.folderPath, safeName);
            const dl = await downloadHttpToLocalFile(item.url, dest);
            if (dl.ok)
                exported += 1;
            else
                failed.push(safeName);
        }
        return { exported, failed };
    });
    electron_1.ipcMain.handle("clipforge:reveal-in-explorer", async (_evt, targetPath) => {
        try {
            const resolved = node_path_1.default.resolve(targetPath);
            if (node_fs_1.default.existsSync(resolved)) {
                const stat = node_fs_1.default.statSync(resolved);
                if (stat.isFile()) {
                    electron_1.shell.showItemInFolder(resolved);
                    return true;
                }
                await electron_1.shell.openPath(resolved);
                return true;
            }
            const parent = node_path_1.default.dirname(resolved);
            if (node_fs_1.default.existsSync(parent)) {
                await electron_1.shell.openPath(parent);
                return true;
            }
            return false;
        }
        catch {
            return false;
        }
    });
    electron_1.ipcMain.handle("clipforge:open-logs-folder", async () => {
        const { logsDir } = getDesktopPaths();
        await promises_1.default.mkdir(logsDir, { recursive: true });
        const result = await electron_1.shell.openPath(logsDir);
        return result === "";
    });
    electron_1.ipcMain.handle("clipforge:get-app-info", async () => {
        const paths = getDesktopPaths();
        return {
            version: electron_1.app.getVersion(),
            dataDir: paths.dataDir,
            logsDir: paths.logsDir,
            defaultExportDir: paths.defaultExportDir,
            platform: process.platform,
        };
    });
    electron_1.ipcMain.on("clipforge:set-taskbar-progress", (_evt, progress) => {
        if (!mainWindow || mainWindow.isDestroyed())
            return;
        if (progress === null || !Number.isFinite(progress)) {
            mainWindow.setProgressBar(-1);
        }
        else {
            mainWindow.setProgressBar(Math.max(0, Math.min(1, progress)));
        }
    });
    electron_1.ipcMain.on("clipforge:notify", (_evt, payload) => {
        if (!electron_1.Notification.isSupported())
            return;
        const title = payload?.title || "ClipForge Studio";
        const body = payload?.body || "";
        new electron_1.Notification({ title, body }).show();
    });
}
async function bootBackendAndWindow() {
    const paths = getDesktopPaths();
    desktopToken =
        process.env.CLIPFORGE_DESKTOP_TOKEN?.trim() ||
            node_crypto_1.default.randomBytes(32).toString("hex");
    const safeStorageUrl = await startSafeStorageBridge(desktopToken);
    const devUrl = process.env.CLIPFORGE_ELECTRON_DEV_URL?.trim();
    if (devUrl) {
        serverBaseUrl = devUrl.replace(/\/+$/, "");
    }
    else {
        const port = await findFreePort();
        serverBaseUrl = `http://127.0.0.1:${port}`;
        const { serverJs, resourcesPath } = resolveStandaloneServerEntry();
        const childEnv = {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
            NODE_ENV: "production",
            HOSTNAME: "127.0.0.1",
            PORT: String(port),
            APP_BASE_URL: serverBaseUrl,
            CLIPFORGE_DESKTOP: "1",
            CLIPFORGE_DATA_DIR: paths.dataDir,
            DATABASE_URL: `file:${node_path_1.default.join(paths.dataDir, "db", "clipforge.db").replace(/\\/g, "/")}`,
            CLIPFORGE_RESOURCES_PATH: resourcesPath,
            CLIPFORGE_DESKTOP_TOKEN: desktopToken,
            CLIPFORGE_SAFE_STORAGE_URL: safeStorageUrl,
        };
        writeDesktopLog("info", "standalone.spawning", {
            port,
            dataDir: paths.dataDir,
        });
        serverProcess = (0, node_child_process_1.spawn)(process.execPath, [serverJs], {
            cwd: node_path_1.default.dirname(serverJs),
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        serverProcess.stdout?.on("data", (chunk) => {
            const msg = chunk.toString("utf8").trim();
            if (msg)
                writeDesktopLog("info", "standalone.stdout", { msg: msg.slice(0, 500) });
        });
        serverProcess.stderr?.on("data", (chunk) => {
            const msg = chunk.toString("utf8").trim();
            if (msg)
                writeDesktopLog("warn", "standalone.stderr", { msg: msg.slice(0, 500) });
        });
        serverProcess.on("exit", (code) => {
            if (!isQuitting) {
                writeDesktopLog("error", "standalone.exited_unexpectedly", { code });
            }
        });
    }
    // Inject internal desktop token only for requests targeting our loopback Next.js server
    electron_1.session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${serverBaseUrl}/*`] }, (details, callback) => {
        const nextHeaders = {
            ...details.requestHeaders,
            "X-ClipForge-Desktop-Token": desktopToken,
        };
        callback({ requestHeaders: nextHeaders });
    });
    const bounds = loadWindowBounds();
    const preloadPath = node_path_1.default.join(__dirname, "preload.js");
    const iconPath = electron_1.app.isPackaged
        ? node_path_1.default.join(process.resourcesPath, "icon.ico")
        : node_path_1.default.resolve(__dirname, "..", "assets", "icon.ico");
    mainWindow = new electron_1.BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        minWidth: 1024,
        minHeight: 680,
        title: "ClipForge Studio",
        backgroundColor: "#0b0e14",
        show: false,
        ...(node_fs_1.default.existsSync(iconPath) ? { icon: iconPath } : {}),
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
            void electron_1.shell.openExternal(url);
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
const gotSingleInstanceLock = electron_1.app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    electron_1.app.quit();
}
else {
    electron_1.app.on("second-instance", () => {
        if (mainWindow) {
            if (mainWindow.isMinimized())
                mainWindow.restore();
            mainWindow.focus();
        }
    });
    electron_1.app.whenReady().then(async () => {
        registerIpcHandlers();
        try {
            await bootBackendAndWindow();
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            writeDesktopLog("error", "app.boot_failed", { error: msg });
            electron_1.dialog.showErrorBox("ClipForge Startup Error", msg);
            isQuitting = true;
            killServerProcessTree();
            electron_1.app.quit();
        }
    });
    electron_1.app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            electron_1.app.quit();
        }
    });
    electron_1.app.on("before-quit", () => {
        isQuitting = true;
        if (safeStorageServer) {
            try {
                safeStorageServer.close();
            }
            catch {
                // Ignore close error
            }
            safeStorageServer = null;
        }
        killServerProcessTree();
    });
}
