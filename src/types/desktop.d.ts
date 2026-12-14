export interface DesktopOpenVideoResult {
  canceled: boolean;
  filePath?: string;
  fileName?: string;
  sizeBytes?: number;
}

export interface DesktopOpenSubtitleResult {
  canceled: boolean;
  filePath?: string;
  fileName?: string;
}

export interface DesktopSaveFileOptions {
  defaultName: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface DesktopSaveFileResult {
  canceled: boolean;
  filePath?: string;
}

export interface DesktopChooseFolderOptions {
  title?: string;
  defaultPath?: string;
}

export interface DesktopChooseFolderResult {
  canceled: boolean;
  folderPath?: string;
}

export interface DesktopDownloadToFileOptions {
  url: string;
  targetPath: string;
}

export interface DesktopDownloadToFileResult {
  ok: boolean;
  bytesWritten?: number;
  error?: string;
}

export interface DesktopExportFilesToFolderOptions {
  items: Array<{ url: string; filename: string }>;
  folderPath: string;
}

export interface DesktopExportFilesToFolderResult {
  exported: number;
  failed: string[];
}

export interface DesktopAppInfo {
  version: string;
  dataDir: string;
  logsDir: string;
  defaultExportDir: string;
  platform: string;
}

export interface ClipForgeDesktopBridge {
  isDesktop: true;
  openVideoDialog(): Promise<DesktopOpenVideoResult>;
  openSubtitleDialog(): Promise<DesktopOpenSubtitleResult>;
  getPathForDroppedFile(file: File): string | null;
  saveFileDialog(opts: DesktopSaveFileOptions): Promise<DesktopSaveFileResult>;
  chooseFolderDialog(
    opts?: DesktopChooseFolderOptions
  ): Promise<DesktopChooseFolderResult>;
  downloadToFile(
    opts: DesktopDownloadToFileOptions
  ): Promise<DesktopDownloadToFileResult>;
  exportFilesToFolder(
    opts: DesktopExportFilesToFolderOptions
  ): Promise<DesktopExportFilesToFolderResult>;
  revealInExplorer(targetPath: string): Promise<boolean>;
  openLogsFolder(): Promise<boolean>;
  getAppInfo(): Promise<DesktopAppInfo>;
  setTaskbarProgress(progress: number | null): void;
  notify(title: string, body: string): void;
}

declare global {
  interface Window {
    clipforgeDesktop?: ClipForgeDesktopBridge;
  }
}

export {};
