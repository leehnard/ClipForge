import {
  isPlaceholderTranscriptSegments,
  isPlaceholderTranscriptText,
  type TranscriptRuntimeStatus,
} from "@/lib/captions/transcript-status";
import { getEnv } from "@/lib/env";
import { resolveWhisperCliPath } from "@/lib/ffmpeg/binaries";
import { getDecryptedApiKeys, getRuntimeSettings } from "@/lib/settings/store";
import type { TranscriptProviderId, WhisperModelId } from "@/lib/settings/types";
import { findBestDownloadedWhisperModel } from "./whisper-models";

export {
  isPlaceholderTranscriptSegments,
  isPlaceholderTranscriptText,
  type TranscriptRuntimeStatus,
};

function buildTranscriptRuntimeStatus(input: {
  provider: TranscriptProviderId;
  whisperModel: WhisperModelId;
  geminiApiKey: string;
  geminiTranscribeModel: string;
  openaiApiKey: string;
  openaiTranscribeModel: string;
}): TranscriptRuntimeStatus {
  const { provider } = input;

  if (provider === "whisper-local") {
    const hasBinary = Boolean(resolveWhisperCliPath());
    const downloaded = findBestDownloadedWhisperModel(input.whisperModel);
    const ready = hasBinary && Boolean(downloaded);

    if (ready && downloaded) {
      return {
        configuredProvider: "whisper-local",
        realAsrConfigured: true,
        activeLabel: `Whisper Local (${downloaded.modelId})`,
        missingEnvVars: [],
        guidance: `Offline Whisper ASR (${downloaded.modelId}) is ready with zero API keys required.`,
      };
    }

    const missing: string[] = [];
    if (!hasBinary) missing.push("WHISPER_CLI_PATH");
    if (!downloaded) missing.push("WHISPER_MODEL");

    return {
      configuredProvider: "whisper-local",
      realAsrConfigured: false,
      activeLabel: !hasBinary
        ? "Whisper Local (whisper-cli.exe missing — dev fallback)"
        : "Whisper Local (offline model not downloaded — dev fallback)",
      missingEnvVars: missing,
      guidance: !hasBinary
        ? 'TRANSCRIPT_PROVIDER="whisper-local" is selected, but whisper-cli.exe was not found. Reinstall or run fetch-whisper-bin, switch provider in Settings, or import an .srt/.vtt file.'
        : 'TRANSCRIPT_PROVIDER="whisper-local" is selected, but no offline Whisper model is downloaded yet. Click "Download Offline Voice Model" or configure Settings.',
    };
  }

  if (provider === "gemini") {
    const hasKey = Boolean(input.geminiApiKey.trim());
    return {
      configuredProvider: "gemini",
      realAsrConfigured: hasKey,
      activeLabel: hasKey
        ? `Gemini Transcribe (${input.geminiTranscribeModel})`
        : "Gemini Transcribe (missing GEMINI_API_KEY)",
      missingEnvVars: hasKey ? [] : ["GEMINI_API_KEY"],
      guidance: hasKey
        ? "Gemini verbatim speech-to-text transcription is configured and ready."
        : 'TRANSCRIPT_PROVIDER is set to "gemini", but GEMINI_API_KEY is empty. Add your key in Settings, switch to Whisper Local, or upload an .srt/.vtt subtitle file.',
    };
  }

  if (provider === "openai") {
    const hasKey = Boolean(input.openaiApiKey.trim());
    return {
      configuredProvider: "openai",
      realAsrConfigured: hasKey,
      activeLabel: hasKey
        ? `OpenAI Whisper (${input.openaiTranscribeModel})`
        : "OpenAI Whisper (missing OPENAI_API_KEY)",
      missingEnvVars: hasKey ? [] : ["OPENAI_API_KEY"],
      guidance: hasKey
        ? "OpenAI Whisper speech-to-text transcription is configured and ready."
        : 'TRANSCRIPT_PROVIDER is set to "openai", but OPENAI_API_KEY is empty. Add your key in Settings, switch to Whisper Local, or upload an .srt/.vtt subtitle file.',
    };
  }

  return {
    configuredProvider: "dev",
    realAsrConfigured: false,
    activeLabel: "dev-local (FFmpeg activity windows only — no speech ASR)",
    missingEnvVars: ["TRANSCRIPT_PROVIDER"],
    guidance:
      'Real automatic speech-to-text is not configured (TRANSCRIPT_PROVIDER="dev" generates placeholder audio-window markers only, unless an .srt/.vtt file is attached). Switch to Offline Whisper in Settings or import an .srt/.vtt subtitle file.',
  };
}

export function getTranscriptRuntimeStatus(): TranscriptRuntimeStatus {
  const env = getEnv();
  return buildTranscriptRuntimeStatus({
    provider: env.TRANSCRIPT_PROVIDER,
    whisperModel: env.WHISPER_MODEL,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiTranscribeModel: env.GEMINI_TRANSCRIBE_MODEL,
    openaiApiKey: env.OPENAI_API_KEY,
    openaiTranscribeModel: env.OPENAI_TRANSCRIBE_MODEL,
  });
}

export async function getTranscriptRuntimeStatusAsync(): Promise<TranscriptRuntimeStatus> {
  const env = getEnv();
  const [settings, keys] = await Promise.all([
    getRuntimeSettings(),
    getDecryptedApiKeys(),
  ]);
  return buildTranscriptRuntimeStatus({
    provider: settings.transcriptProvider,
    whisperModel: settings.whisperModel,
    geminiApiKey: keys.geminiApiKey,
    geminiTranscribeModel: env.GEMINI_TRANSCRIBE_MODEL,
    openaiApiKey: keys.openaiApiKey,
    openaiTranscribeModel: env.OPENAI_TRANSCRIBE_MODEL,
  });
}
