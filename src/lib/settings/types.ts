export type TranscriptProviderId =
  | "whisper-local"
  | "dev"
  | "gemini"
  | "openai";

export type WhisperModelId = "tiny" | "base" | "small";

export type AgentProviderId =
  | "auto"
  | "antigravity-sdk"
  | "local-ollama"
  | "deterministic"
  | "gemini";

export type VideoEncoderMode =
  | "auto"
  | "h264_nvenc"
  | "h264_amf"
  | "h264_qsv"
  | "libx264";

export type SecretProtectionMode = "dpapi" | "local";

export interface EncryptedSecretsMap {
  geminiApiKey?: string;
  openaiApiKey?: string;
}

export interface RuntimeSettings {
  transcriptProvider: TranscriptProviderId;
  whisperModel: WhisperModelId;
  agentProvider: AgentProviderId;
  ollamaBaseUrl: string;
  ollamaModel: string;
  videoEncoder: VideoEncoderMode;
  defaultExportDir: string;
  encryptedSecrets: EncryptedSecretsMap;
}

export interface PublicRuntimeSettings {
  transcriptProvider: TranscriptProviderId;
  whisperModel: WhisperModelId;
  agentProvider: AgentProviderId;
  ollamaBaseUrl: string;
  ollamaModel: string;
  videoEncoder: VideoEncoderMode;
  defaultExportDir: string;
  hasGeminiApiKey: boolean;
  geminiApiKeyMasked?: string;
  hasOpenaiApiKey: boolean;
  openaiApiKeyMasked?: string;
  secretProtectionMode: SecretProtectionMode;
}

export interface UpdateRuntimeSettingsInput {
  transcriptProvider?: TranscriptProviderId;
  whisperModel?: WhisperModelId;
  agentProvider?: AgentProviderId;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  videoEncoder?: VideoEncoderMode;
  defaultExportDir?: string;
  geminiApiKey?: string | null;
  openaiApiKey?: string | null;
}
