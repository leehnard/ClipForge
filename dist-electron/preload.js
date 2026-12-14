"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
electron_1.contextBridge.exposeInMainWorld("clipforgeDesktop", {
    isDesktop: true,
    openVideoDialog: () => electron_1.ipcRenderer.invoke("clipforge:open-video-dialog"),
    openSubtitleDialog: () => electron_1.ipcRenderer.invoke("clipforge:open-subtitle-dialog"),
    getPathForDroppedFile: (file) => {
        try {
            const p = electron_1.webUtils.getPathForFile(file);
            return p || null;
        }
        catch {
            return null;
        }
    },
    saveFileDialog: (opts) => electron_1.ipcRenderer.invoke("clipforge:save-file-dialog", opts),
    chooseFolderDialog: (opts) => electron_1.ipcRenderer.invoke("clipforge:choose-folder-dialog", opts),
    downloadToFile: (opts) => electron_1.ipcRenderer.invoke("clipforge:download-to-file", opts),
    exportFilesToFolder: (opts) => electron_1.ipcRenderer.invoke("clipforge:export-files-to-folder", opts),
    revealInExplorer: (targetPath) => electron_1.ipcRenderer.invoke("clipforge:reveal-in-explorer", targetPath),
    openLogsFolder: () => electron_1.ipcRenderer.invoke("clipforge:open-logs-folder"),
    getAppInfo: () => electron_1.ipcRenderer.invoke("clipforge:get-app-info"),
    setTaskbarProgress: (progress) => electron_1.ipcRenderer.send("clipforge:set-taskbar-progress", progress),
    notify: (title, body) => electron_1.ipcRenderer.send("clipforge:notify", { title, body }),
});
