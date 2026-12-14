"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  KeyRound,
  Loader2,
  Mic,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { EncoderCapabilities } from "@/lib/ffmpeg/encoders";
import { formatBytes } from "@/lib/format";
import type { WhisperModelInfo } from "@/lib/providers/transcript/whisper-models";
import type {
  AgentProviderId,
  PublicRuntimeSettings,
  TranscriptProviderId,
  VideoEncoderMode,
  WhisperModelId,
} from "@/lib/settings/types";

interface StorageSummary {
  dataDir: string;
  logsDir: string;
  dbBytes: number;
  storageBytes: number;
  whisperBytes: number;
  logsBytes: number;
  totalBytes: number;
}

interface SettingsClientProps {
  initialSettings: PublicRuntimeSettings;
  initialWarnings: string[];
  initialEncoderCapabilities: EncoderCapabilities;
  initialWhisperModels: WhisperModelInfo[];
  whisperBinaryAvailable: boolean;
  paths: {
    dataDir: string;
    logsDir: string;
    whisperModelsDir: string;
    storageDir: string;
  };
}

export function SettingsClient({
  initialSettings,
  initialWarnings,
  initialEncoderCapabilities,
  initialWhisperModels,
  whisperBinaryAvailable,
  paths,
}: SettingsClientProps) {
  const [transcriptProvider, setTranscriptProvider] =
    useState<TranscriptProviderId>(initialSettings.transcriptProvider);
  const [whisperModel, setWhisperModel] = useState<WhisperModelId>(
    initialSettings.whisperModel
  );
  const [agentProvider, setAgentProvider] = useState<AgentProviderId>(
    initialSettings.agentProvider
  );
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(
    initialSettings.ollamaBaseUrl
  );
  const [ollamaModel, setOllamaModel] = useState(initialSettings.ollamaModel);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaCheckStatus, setOllamaCheckStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [testingOllama, setTestingOllama] = useState(false);

  const [videoEncoder, setVideoEncoder] = useState<VideoEncoderMode>(
    initialSettings.videoEncoder
  );
  const [defaultExportDir, setDefaultExportDir] = useState(
    initialSettings.defaultExportDir
  );

  const [hasGeminiKey, setHasGeminiKey] = useState(
    initialSettings.hasGeminiApiKey
  );
  const [geminiMasked, setGeminiMasked] = useState(
    initialSettings.geminiApiKeyMasked
  );
  const [geminiApiKeyInput, setGeminiApiKeyInput] = useState("");
  const [clearGeminiKey, setClearGeminiKey] = useState(false);

  const [hasOpenaiKey, setHasOpenaiKey] = useState(
    initialSettings.hasOpenaiApiKey
  );
  const [openaiMasked, setOpenaiMasked] = useState(
    initialSettings.openaiApiKeyMasked
  );
  const [openaiApiKeyInput, setOpenaiApiKeyInput] = useState("");
  const [clearOpenaiKey, setClearOpenaiKey] = useState(false);

  const [whisperModels, setWhisperModels] =
    useState<WhisperModelInfo[]>(initialWhisperModels);
  const [downloadingModelId, setDownloadingModelId] =
    useState<WhisperModelId | null>(null);

  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(
    null
  );
  const [cleaningStorage, setCleaningStorage] = useState(false);
  const [cleanupFeedback, setCleanupFeedback] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDesktop, setIsDesktop] = useState(false);

  const refreshStorage = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/storage", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as StorageSummary;
        setStorageSummary(data);
      }
    } catch {
      // Ignore transient load error
    }
  }, []);

  const refreshWhisperModels = useCallback(async () => {
    try {
      const res = await fetch("/api/whisper/models", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { models: WhisperModelInfo[] };
        setWhisperModels(data.models);
      }
    } catch {
      // Ignore transient load error
    }
  }, []);

  useEffect(() => {
    setIsDesktop(Boolean(window.clipforgeDesktop?.isDesktop));
    void refreshStorage();
  }, [refreshStorage]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setErrorMessage(null);

    try {
      const payload: Record<string, unknown> = {
        transcriptProvider,
        whisperModel,
        agentProvider,
        ollamaBaseUrl: ollamaBaseUrl.trim(),
        ollamaModel: ollamaModel.trim(),
        videoEncoder,
        defaultExportDir: defaultExportDir.trim(),
      };

      if (clearGeminiKey) {
        payload.geminiApiKey = null;
      } else if (geminiApiKeyInput.trim()) {
        payload.geminiApiKey = geminiApiKeyInput.trim();
      }

      if (clearOpenaiKey) {
        payload.openaiApiKey = null;
      } else if (openaiApiKeyInput.trim()) {
        payload.openaiApiKey = openaiApiKeyInput.trim();
      }

      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        settings?: PublicRuntimeSettings;
        error?: string;
      };
      if (!res.ok || !data.settings) {
        throw new Error(data.error ?? "Failed to save settings.");
      }

      setHasGeminiKey(data.settings.hasGeminiApiKey);
      setGeminiMasked(data.settings.geminiApiKeyMasked);
      setGeminiApiKeyInput("");
      setClearGeminiKey(false);

      setHasOpenaiKey(data.settings.hasOpenaiApiKey);
      setOpenaiMasked(data.settings.openaiApiKeyMasked);
      setOpenaiApiKeyInput("");
      setClearOpenaiKey(false);

      setSaveMessage("Settings saved.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save settings."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadWhisper = async (modelId: WhisperModelId) => {
    setDownloadingModelId(modelId);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/whisper/models/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId, setActive: true }),
      });
      const data = (await res.json()) as {
        models?: WhisperModelInfo[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Whisper model download failed.");
      }
      if (data.models) {
        setWhisperModels(data.models);
      } else {
        await refreshWhisperModels();
      }
      setWhisperModel(modelId);
      await refreshStorage();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to download Whisper model."
      );
    } finally {
      setDownloadingModelId(null);
    }
  };

  const handleDeleteWhisper = async (modelId: WhisperModelId) => {
    setErrorMessage(null);
    try {
      const res = await fetch(
        `/api/whisper/models/download?modelId=${encodeURIComponent(modelId)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        const data = (await res.json()) as { models?: WhisperModelInfo[] };
        if (data.models) setWhisperModels(data.models);
        await refreshStorage();
      }
    } catch {
      // Ignore delete error
    }
  };

  const handleTestOllama = async () => {
    setTestingOllama(true);
    setOllamaCheckStatus(null);
    try {
      const res = await fetch("/api/settings/ollama", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: ollamaBaseUrl.trim() }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        models: string[];
        error?: string;
      };
      if (data.ok) {
        setOllamaModels(data.models);
        if (data.models.length > 0 && !data.models.includes(ollamaModel)) {
          setOllamaModel(data.models[0]);
        }
        setOllamaCheckStatus({
          ok: true,
          message:
            data.models.length > 0
              ? `Connected (${data.models.length} models found).`
              : "Connected, but no Ollama models are pulled yet.",
        });
      } else {
        setOllamaCheckStatus({
          ok: false,
          message: data.error ?? "Unable to connect to Ollama.",
        });
      }
    } catch (err) {
      setOllamaCheckStatus({
        ok: false,
        message:
          err instanceof Error ? err.message : "Ollama connection test failed.",
      });
    } finally {
      setTestingOllama(false);
    }
  };

  const handleChooseExportDir = async () => {
    if (!window.clipforgeDesktop) return;
    const res = await window.clipforgeDesktop.chooseFolderDialog({
      title: "Choose Default Clip Export Folder",
      defaultPath: defaultExportDir,
    });
    if (!res.canceled && res.folderPath) {
      setDefaultExportDir(res.folderPath);
    }
  };

  const handleCleanStorage = async () => {
    setCleaningStorage(true);
    setCleanupFeedback(null);
    try {
      const res = await fetch("/api/settings/storage", { method: "POST" });
      if (res.ok) {
        const data = (await res.json()) as {
          freedBytes: number;
          filesRemoved: number;
          storage: StorageSummary;
        };
        setStorageSummary(data.storage);
        setCleanupFeedback(
          `Removed ${data.filesRemoved} stale file(s), freed ${formatBytes(data.freedBytes)}.`
        );
      }
    } finally {
      setCleaningStorage(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Studio Settings
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure offline Whisper transcription, AI editing agents, GPU video encoding, and local storage.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>
            Secrets Protection:{" "}
            {initialSettings.secretProtectionMode === "dpapi"
              ? "Windows DPAPI"
              : "Local AES-256-GCM"}
          </span>
        </div>
      </div>

      {initialWarnings.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4" />
            <span>Configuration Fallbacks Active</span>
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
            {initialWarnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Transcription Section */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
          <div className="flex items-center gap-2.5 border-b border-slate-200 pb-4 dark:border-slate-800">
            <Mic className="h-5 w-5 text-indigo-500" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Transcription &amp; Speech-to-Text
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Offline whisper.cpp runs locally with word-level timestamps and zero API keys.
              </p>
            </div>
          </div>

          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="transcriptProvider"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Transcription Provider
              </label>
              <select
                id="transcriptProvider"
                name="transcriptProvider"
                value={transcriptProvider}
                onChange={(e) =>
                  setTranscriptProvider(e.target.value as TranscriptProviderId)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="whisper-local">
                  Offline Whisper (whisper.cpp)
                </option>
                <option value="dev">FFmpeg Activity Fallback (dev)</option>
                <option value="gemini">Google Gemini API</option>
                <option value="openai">OpenAI Whisper API</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="whisperModel"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Whisper Model
              </label>
              <select
                id="whisperModel"
                name="whisperModel"
                value={whisperModel}
                onChange={(e) =>
                  setWhisperModel(e.target.value as WhisperModelId)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="tiny">tiny (~74 MB, fastest)</option>
                <option value="base">base (~141 MB, recommended)</option>
                <option value="small">small (~465 MB, best accuracy)</option>
              </select>
            </div>
          </div>

          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Offline GGML Voice Models
              </span>
              <span
                className={`text-xs font-medium ${
                  whisperBinaryAvailable
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-amber-600 dark:text-amber-400"
                }`}
              >
                {whisperBinaryAvailable
                  ? "whisper-cli.exe ready"
                  : "whisper-cli.exe missing"}
              </span>
            </div>

            <div className="mt-3 space-y-2.5">
              {whisperModels.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      {m.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {m.description} ·{" "}
                      {m.downloaded
                        ? `Downloaded (${formatBytes(m.sizeBytes)})`
                        : `Not downloaded (${formatBytes(m.expectedSizeBytes)})`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {m.downloaded ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Cached
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteWhisper(m.id)}
                          aria-label={`Remove ${m.id} model`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleDownloadWhisper(m.id)}
                        disabled={downloadingModelId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        {downloadingModelId === m.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {downloadingModelId === m.id
                          ? "Downloading…"
                          : "Download"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-5">
            <label
              htmlFor="openaiApiKey"
              className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-200"
            >
              <KeyRound className="h-3.5 w-3.5 text-slate-400" />
              OpenAI API Key (Optional, for OpenAI Whisper)
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                id="openaiApiKey"
                name="openaiApiKey"
                type="password"
                autoComplete="off"
                value={openaiApiKeyInput}
                onChange={(e) => {
                  setOpenaiApiKeyInput(e.target.value);
                  setClearOpenaiKey(false);
                }}
                placeholder={
                  hasOpenaiKey
                    ? `Saved (${openaiMasked ?? "••••"}) — enter new key to replace`
                    : "sk-..."
                }
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              {hasOpenaiKey && !clearOpenaiKey && (
                <button
                  type="button"
                  onClick={() => {
                    setClearOpenaiKey(true);
                    setOpenaiApiKeyInput("");
                  }}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Clear Saved Key
                </button>
              )}
              {clearOpenaiKey && (
                <span className="text-xs text-amber-500">
                  Will remove on save
                </span>
              )}
            </div>
          </div>
        </section>

        {/* AI Editing Agents Section */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
          <div className="flex items-center gap-2.5 border-b border-slate-200 pb-4 dark:border-slate-800">
            <Bot className="h-5 w-5 text-indigo-500" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                AI Editing Agents
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose between automatic local runtime selection, local Ollama, Antigravity SDK, deterministic offline rules, or Gemini.
              </p>
            </div>
          </div>

          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="agentProvider"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                AI Editing Agent Provider
              </label>
              <select
                id="agentProvider"
                name="agentProvider"
                value={agentProvider}
                onChange={(e) =>
                  setAgentProvider(e.target.value as AgentProviderId)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto">Auto (SDK / Ollama / Deterministic)</option>
                <option value="antigravity-sdk">
                  Antigravity Python SDK (Ollama / LiteRT)
                </option>
                <option value="local-ollama">Local Ollama Server</option>
                <option value="deterministic">
                  Deterministic Offline (Instant)
                </option>
                <option value="gemini">Google Gemini API</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="ollamaBaseUrl"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Ollama Base URL
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="ollamaBaseUrl"
                  name="ollamaBaseUrl"
                  type="url"
                  value={ollamaBaseUrl}
                  onChange={(e) => setOllamaBaseUrl(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleTestOllama()}
                  disabled={testingOllama}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {testingOllama ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Test
                </button>
              </div>
              {ollamaCheckStatus && (
                <p
                  className={`mt-1.5 text-xs ${
                    ollamaCheckStatus.ok
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {ollamaCheckStatus.message}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="ollamaModel"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Ollama Model
              </label>
              {ollamaModels.length > 0 ? (
                <select
                  id="ollamaModel"
                  name="ollamaModel"
                  value={ollamaModel}
                  onChange={(e) => setOllamaModel(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {ollamaModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="ollamaModel"
                  name="ollamaModel"
                  type="text"
                  value={ollamaModel}
                  onChange={(e) => setOllamaModel(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              )}
            </div>

            <div>
              <label
                htmlFor="geminiApiKey"
                className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                Gemini API Key (Optional)
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  id="geminiApiKey"
                  name="geminiApiKey"
                  type="password"
                  autoComplete="off"
                  value={geminiApiKeyInput}
                  onChange={(e) => {
                    setGeminiApiKeyInput(e.target.value);
                    setClearGeminiKey(false);
                  }}
                  placeholder={
                    hasGeminiKey
                      ? `Saved (${geminiMasked ?? "••••"}) — enter new key to replace`
                      : "AIza..."
                  }
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                {hasGeminiKey && !clearGeminiKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearGeminiKey(true);
                      setGeminiApiKeyInput("");
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Clear
                  </button>
                )}
              </div>
              {clearGeminiKey && (
                <span className="mt-1 block text-xs text-amber-500">
                  Will remove on save
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Video Rendering & Hardware Acceleration Section */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
          <div className="flex items-center gap-2.5 border-b border-slate-200 pb-4 dark:border-slate-800">
            <Cpu className="h-5 w-5 text-indigo-500" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Video Rendering &amp; Hardware Acceleration
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Select GPU acceleration or CPU encoding and manage ClipForge storage and logs.
              </p>
            </div>
          </div>

          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="videoEncoder"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Video Encoder
              </label>
              <select
                id="videoEncoder"
                name="videoEncoder"
                value={videoEncoder}
                onChange={(e) =>
                  setVideoEncoder(e.target.value as VideoEncoderMode)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto">
                  Auto (Prefer GPU, Fallback CPU libx264)
                </option>
                <option value="h264_nvenc">
                  NVIDIA NVENC (
                  {initialEncoderCapabilities.encoders.h264_nvenc?.available
                    ? "Detected"
                    : "Unavailable"}
                  )
                </option>
                <option value="h264_amf">
                  AMD AMF (
                  {initialEncoderCapabilities.encoders.h264_amf?.available
                    ? "Detected"
                    : "Unavailable"}
                  )
                </option>
                <option value="h264_qsv">
                  Intel QSV (
                  {initialEncoderCapabilities.encoders.h264_qsv?.available
                    ? "Detected"
                    : "Unavailable"}
                  )
                </option>
                <option value="libx264">CPU libx264 (Universal)</option>
              </select>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                {(
                  [
                    [
                      "NVENC",
                      Boolean(
                        initialEncoderCapabilities.encoders.h264_nvenc?.available
                      ),
                    ],
                    [
                      "AMF",
                      Boolean(
                        initialEncoderCapabilities.encoders.h264_amf?.available
                      ),
                    ],
                    [
                      "QSV",
                      Boolean(
                        initialEncoderCapabilities.encoders.h264_qsv?.available
                      ),
                    ],
                    [
                      "libx264",
                      Boolean(
                        initialEncoderCapabilities.encoders.libx264?.available
                      ),
                    ],
                  ] as const
                ).map(([label, available]) => (
                  <span
                    key={label}
                    className={`rounded-full px-2 py-0.5 font-medium ${
                      available
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-slate-200/80 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {label}: {available ? "Ready" : "No"}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="defaultExportDir"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Default Export Directory
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="defaultExportDir"
                  name="defaultExportDir"
                  type="text"
                  value={defaultExportDir}
                  onChange={(e) => setDefaultExportDir(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                {isDesktop && (
                  <button
                    type="button"
                    onClick={() => void handleChooseExportDir()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Browse…
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-200">
                <HardDrive className="h-4 w-4 text-indigo-500" />
                <span>
                  Local Data &amp; Storage (
                  {storageSummary
                    ? formatBytes(storageSummary.totalBytes)
                    : "Calculating…"}
                  )
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCleanStorage()}
                  disabled={cleaningStorage}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {cleaningStorage ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Clean Cache
                </button>
                {isDesktop && (
                  <button
                    type="button"
                    onClick={() =>
                      void window.clipforgeDesktop?.openLogsFolder()
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Open Logs Folder
                  </button>
                )}
              </div>
            </div>
            <div className="mt-2 grid gap-2 text-xs text-slate-500 dark:text-slate-400 sm:grid-cols-2">
              <div>Data Root: {paths.dataDir}</div>
              <div>Logs: {paths.logsDir}</div>
              {storageSummary && (
                <>
                  <div>
                    DB: {formatBytes(storageSummary.dbBytes)} · Media:{" "}
                    {formatBytes(storageSummary.storageBytes)}
                  </div>
                  <div>
                    Whisper Models: {formatBytes(storageSummary.whisperBytes)} ·
                    Logs: {formatBytes(storageSummary.logsBytes)}
                  </div>
                </>
              )}
            </div>
            {cleanupFeedback && (
              <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">
                {cleanupFeedback}
              </p>
            )}
          </div>
        </section>

        {errorMessage && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
            {errorMessage}
          </div>
        )}

        {saveMessage && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
            {saveMessage}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            Save Settings
          </button>
        </div>
      </form>
    </div>
  );
}
