import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("clipforgeDesktop", {
  isDesktop: true,
  openVideoDialog: () => ipcRenderer.invoke("clipforge:open-video-dialog"),
  openSubtitleDialog: () => ipcRenderer.invoke("clipforge:open-subtitle-dialog"),
  getPathForDroppedFile: (file: File): string | null => {
    try {
      const p = webUtils.getPathForFile(file);
      return p || null;
    } catch {
      return null;
    }
  },
  saveFileDialog: (opts: {
    defaultName: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => ipcRenderer.invoke("clipforge:save-file-dialog", opts),
  chooseFolderDialog: (opts?: { title?: string; defaultPath?: string }) =>
    ipcRenderer.invoke("clipforge:choose-folder-dialog", opts),
  downloadToFile: (opts: { url: string; targetPath: string }) =>
    ipcRenderer.invoke("clipforge:download-to-file", opts),
  exportFilesToFolder: (opts: {
    items: Array<{ url: string; filename: string }>;
    folderPath: string;
  }) => ipcRenderer.invoke("clipforge:export-files-to-folder", opts),
  revealInExplorer: (targetPath: string) =>
    ipcRenderer.invoke("clipforge:reveal-in-explorer", targetPath),
  openLogsFolder: () => ipcRenderer.invoke("clipforge:open-logs-folder"),
  getAppInfo: () => ipcRenderer.invoke("clipforge:get-app-info"),
  setTaskbarProgress: (progress: number | null) =>
    ipcRenderer.send("clipforge:set-taskbar-progress", progress),
  notify: (title: string, body: string) =>
    ipcRenderer.send("clipforge:notify", { title, body }),
});
