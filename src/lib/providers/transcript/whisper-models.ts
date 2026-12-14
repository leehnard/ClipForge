import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createServiceLogger } from "@/lib/logger";
import { getAppPaths } from "@/lib/paths";
import type { WhisperModelId } from "@/lib/settings/types";

const log = createServiceLogger("whisper-models");

export interface WhisperModelSpec {
  id: WhisperModelId;
  name: string;
  description: string;
  filename: string;
  expectedSizeBytes: number;
  sha256: string;
}

export interface WhisperModelInfo extends WhisperModelSpec {
  downloaded: boolean;
  sizeBytes: number;
  filePath: string;
  downloading: boolean;
  progressPercent: number;
}

export interface WhisperDownloadState {
  modelId: WhisperModelId | null;
  status: "idle" | "downloading" | "verifying" | "completed" | "failed";
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
}

const DEFAULT_HF_BASE_URL =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export const WHISPER_MODEL_CATALOG: Record<WhisperModelId, WhisperModelSpec> = {
  tiny: {
    id: "tiny",
    name: "Whisper Tiny (Fast)",
    description: "Fastest offline model (~74 MB). Best for quick drafts on CPU.",
    filename: "ggml-tiny.bin",
    expectedSizeBytes: 77_691_713,
    sha256: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
  },
  base: {
    id: "base",
    name: "Whisper Base (Recommended)",
    description: "Balanced speed and accuracy (~141 MB). Default offline ASR.",
    filename: "ggml-base.bin",
    expectedSizeBytes: 147_951_465,
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
  },
  small: {
    id: "small",
    name: "Whisper Small (High Accuracy)",
    description: "Higher accuracy multilingual offline model (~465 MB).",
    filename: "ggml-small.bin",
    expectedSizeBytes: 487_601_967,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
  },
};

export const WHISPER_MODEL_IDS: readonly WhisperModelId[] = [
  "tiny",
  "base",
  "small",
];

const globalForWhisper = globalThis as unknown as {
  __clipforgeWhisperDownloadState?: WhisperDownloadState;
  __clipforgeWhisperDownloadPromises?: Map<
    WhisperModelId,
    Promise<WhisperModelInfo>
  >;
};

function getDownloadStateRef(): WhisperDownloadState {
  if (!globalForWhisper.__clipforgeWhisperDownloadState) {
    globalForWhisper.__clipforgeWhisperDownloadState = {
      modelId: null,
      status: "idle",
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
    };
  }
  return globalForWhisper.__clipforgeWhisperDownloadState;
}

function getActivePromisesMap(): Map<WhisperModelId, Promise<WhisperModelInfo>> {
  if (!globalForWhisper.__clipforgeWhisperDownloadPromises) {
    globalForWhisper.__clipforgeWhisperDownloadPromises = new Map();
  }
  return globalForWhisper.__clipforgeWhisperDownloadPromises;
}

export function getWhisperDownloadState(): WhisperDownloadState {
  return { ...getDownloadStateRef() };
}

export function getWhisperModelSpec(modelId: WhisperModelId): WhisperModelSpec {
  return WHISPER_MODEL_CATALOG[modelId];
}

export function getWhisperModelFilePath(modelId: WhisperModelId): string {
  const { whisperModelsDir } = getAppPaths();
  return path.join(/*turbopackIgnore: true*/ whisperModelsDir, WHISPER_MODEL_CATALOG[modelId].filename);
}

function readExistingModelSize(filePath: string): number {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0 ? stat.size : 0;
  } catch {
    return 0;
  }
}

export function listWhisperModels(): WhisperModelInfo[] {
  const state = getDownloadStateRef();
  return WHISPER_MODEL_IDS.map((id) => {
    const spec = WHISPER_MODEL_CATALOG[id];
    const filePath = getWhisperModelFilePath(id);
    const sizeBytes = readExistingModelSize(filePath);
    const isDownloadingThis =
      state.modelId === id &&
      (state.status === "downloading" || state.status === "verifying");

    return {
      ...spec,
      downloaded: sizeBytes > 0,
      sizeBytes,
      filePath,
      downloading: isDownloadingThis,
      progressPercent: isDownloadingThis
        ? state.progressPercent
        : sizeBytes > 0
          ? 100
          : 0,
    };
  });
}

export function findBestDownloadedWhisperModel(
  preferredId: WhisperModelId = "base"
): { modelId: WhisperModelId; filePath: string } | null {
  const order: WhisperModelId[] = [
    preferredId,
    ...WHISPER_MODEL_IDS.filter((id) => id !== preferredId),
  ];

  for (const id of order) {
    const filePath = getWhisperModelFilePath(id);
    if (readExistingModelSize(filePath) > 0) {
      return { modelId: id, filePath };
    }
  }
  return null;
}

export interface DownloadWhisperModelOptions {
  signal?: AbortSignal;
  baseUrl?: string;
  expectedSha256?: string;
  skipOfficialIntegrityCheck?: boolean;
  onProgress?: (state: WhisperDownloadState) => void;
}

export async function downloadWhisperModel(
  modelId: WhisperModelId,
  options?: DownloadWhisperModelOptions
): Promise<WhisperModelInfo> {
  const activeMap = getActivePromisesMap();
  const existingPromise = activeMap.get(modelId);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<WhisperModelInfo> => {
    const spec = WHISPER_MODEL_CATALOG[modelId];
    const { whisperModelsDir } = getAppPaths();
    await fsp.mkdir(whisperModelsDir, { recursive: true });

    const destPath = getWhisperModelFilePath(modelId);
    const partPath = `${destPath}.${process.pid}.part`;

    const customBase =
      options?.baseUrl?.trim() ||
      process.env.CLIPFORGE_WHISPER_MODEL_BASE_URL?.trim();
    const baseUrl = (customBase || DEFAULT_HF_BASE_URL).replace(/\/+$/, "");
    const downloadUrl = `${baseUrl}/${spec.filename}`;
    const isOfficialSource = !customBase;

    const state = getDownloadStateRef();
    const updateState = (patch: Partial<WhisperDownloadState>) => {
      Object.assign(state, patch);
      options?.onProgress?.({ ...state });
    };

    updateState({
      modelId,
      status: "downloading",
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: spec.expectedSizeBytes,
      error: undefined,
    });

    let fileHandle: fsp.FileHandle | null = null;
    try {
      const response = await fetch(downloadUrl, {
        headers: { "User-Agent": "ClipForge-Studio" },
        redirect: "follow",
        signal: options?.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to download ${spec.filename} (HTTP ${response.status}).`
        );
      }

      const contentLenHeader = Number(
        response.headers.get("content-length") ?? "0"
      );
      const totalBytes =
        Number.isFinite(contentLenHeader) && contentLenHeader > 0
          ? contentLenHeader
          : spec.expectedSizeBytes;

      const hash = crypto.createHash("sha256");
      let downloadedBytes = 0;
      fileHandle = await fsp.open(partPath, "w");

      const reader = response.body.getReader();
      while (true) {
        if (options?.signal?.aborted) {
          throw new Error("Whisper model download cancelled.");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const chunk = Buffer.from(
          value.buffer,
          value.byteOffset,
          value.byteLength
        );
        hash.update(chunk);
        await fileHandle.write(chunk);
        downloadedBytes += chunk.byteLength;

        const pct =
          totalBytes > 0
            ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
            : 0;
        updateState({
          downloadedBytes,
          totalBytes,
          progressPercent: pct,
        });
      }

      await fileHandle.close();
      fileHandle = null;

      updateState({ status: "verifying", progressPercent: 99 });

      if (downloadedBytes <= 0) {
        throw new Error(`Downloaded ${spec.filename} was empty.`);
      }

      const actualSha = hash.digest("hex");
      if (options?.expectedSha256) {
        if (actualSha !== options.expectedSha256.toLowerCase()) {
          throw new Error(
            `Checksum mismatch for ${spec.filename} (expected ${options.expectedSha256}, got ${actualSha}).`
          );
        }
      } else if (isOfficialSource && !options?.skipOfficialIntegrityCheck) {
        if (downloadedBytes !== spec.expectedSizeBytes) {
          throw new Error(
            `Size mismatch for ${spec.filename} (expected ${spec.expectedSizeBytes} bytes, got ${downloadedBytes}).`
          );
        }
        if (actualSha !== spec.sha256) {
          throw new Error(
            `SHA-256 mismatch for ${spec.filename} (expected ${spec.sha256}, got ${actualSha}).`
          );
        }
      }

      await fsp.rename(partPath, destPath);
      updateState({
        status: "completed",
        progressPercent: 100,
        downloadedBytes,
        totalBytes: downloadedBytes,
      });

      log.info({
        event: "whisper.model_downloaded",
        modelId,
        filename: spec.filename,
        sizeBytes: downloadedBytes,
      });

      return (
        listWhisperModels().find((m) => m.id === modelId) ?? {
          ...spec,
          downloaded: true,
          sizeBytes: downloadedBytes,
          filePath: destPath,
          downloading: false,
          progressPercent: 100,
        }
      );
    } catch (err) {
      if (fileHandle) {
        await fileHandle.close().catch(() => undefined);
      }
      await fsp.rm(partPath, { force: true }).catch(() => undefined);
      const message =
        err instanceof Error ? err.message : "Whisper model download failed.";
      updateState({
        status: "failed",
        error: message,
      });
      throw err;
    }
  })().finally(() => {
    activeMap.delete(modelId);
  });

  activeMap.set(modelId, task);
  return task;
}

export async function deleteWhisperModel(modelId: WhisperModelId): Promise<boolean> {
  const filePath = getWhisperModelFilePath(modelId);
  if (!fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
    return false;
  }
  await fsp.unlink(filePath);
  const state = getDownloadStateRef();
  if (state.modelId === modelId && state.status === "completed") {
    state.modelId = null;
    state.status = "idle";
    state.progressPercent = 0;
    state.downloadedBytes = 0;
    state.totalBytes = 0;
  }
  return true;
}
