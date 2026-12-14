import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resetAgentProviderCache } from "@/lib/agents/provider";
import { getEnv } from "@/lib/env";
import { getAppPaths } from "@/lib/paths";
import {
  decryptSecret,
  encryptSecret,
  getSecretProtectionMode,
  maskApiKey,
} from "./crypto";
import type {
  EncryptedSecretsMap,
  PublicRuntimeSettings,
  RuntimeSettings,
  UpdateRuntimeSettingsInput,
} from "./types";

const transcriptProviderSchema = z.enum([
  "whisper-local",
  "dev",
  "gemini",
  "openai",
]);
const whisperModelSchema = z.enum(["tiny", "base", "small"]);
const agentProviderSchema = z.enum([
  "auto",
  "antigravity-sdk",
  "local-ollama",
  "deterministic",
  "gemini",
]);
const videoEncoderSchema = z.enum([
  "auto",
  "h264_nvenc",
  "h264_amf",
  "h264_qsv",
  "libx264",
]);
const urlSchema = z.string().trim().url();
const nonEmptyStringSchema = z.string().trim().min(1);

const updateRuntimeSettingsSchema = z
  .object({
    transcriptProvider: transcriptProviderSchema.optional(),
    whisperModel: whisperModelSchema.optional(),
    agentProvider: agentProviderSchema.optional(),
    ollamaBaseUrl: urlSchema.optional(),
    ollamaModel: nonEmptyStringSchema.optional(),
    videoEncoder: videoEncoderSchema.optional(),
    defaultExportDir: nonEmptyStringSchema.optional(),
    geminiApiKey: z.string().nullable().optional(),
    openaiApiKey: z.string().nullable().optional(),
  })
  .strict();

export function getDefaultRuntimeSettings(): RuntimeSettings {
  const env = getEnv();
  return {
    transcriptProvider: env.TRANSCRIPT_PROVIDER,
    whisperModel: env.WHISPER_MODEL,
    agentProvider: env.AGENT_PROVIDER,
    ollamaBaseUrl: env.OLLAMA_BASE_URL,
    ollamaModel: env.OLLAMA_MODEL,
    videoEncoder: "auto",
    defaultExportDir: path.join(os.homedir(), "Videos", "ClipForge"),
    encryptedSecrets: {},
  };
}

function recoverField<T>(schema: z.ZodType<T>, raw: unknown, fallback: T): T {
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : fallback;
}

export async function getRuntimeSettings(): Promise<RuntimeSettings> {
  const defaults = getDefaultRuntimeSettings();
  const { settingsFile } = getAppPaths();

  try {
    if (!fs.existsSync(settingsFile)) {
      return defaults;
    }
    const raw = fs.readFileSync(settingsFile, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return defaults;
    }

    const record = parsed as Record<string, unknown>;
    const rawSecrets =
      record.encryptedSecrets &&
      typeof record.encryptedSecrets === "object" &&
      !Array.isArray(record.encryptedSecrets)
        ? (record.encryptedSecrets as Record<string, unknown>)
        : {};

    const encryptedSecrets: EncryptedSecretsMap = {};
    if (
      typeof rawSecrets.geminiApiKey === "string" &&
      rawSecrets.geminiApiKey.length > 0
    ) {
      encryptedSecrets.geminiApiKey = rawSecrets.geminiApiKey;
    }
    if (
      typeof rawSecrets.openaiApiKey === "string" &&
      rawSecrets.openaiApiKey.length > 0
    ) {
      encryptedSecrets.openaiApiKey = rawSecrets.openaiApiKey;
    }

    return {
      transcriptProvider: recoverField(
        transcriptProviderSchema,
        record.transcriptProvider,
        defaults.transcriptProvider
      ),
      whisperModel: recoverField(
        whisperModelSchema,
        record.whisperModel,
        defaults.whisperModel
      ),
      agentProvider: recoverField(
        agentProviderSchema,
        record.agentProvider,
        defaults.agentProvider
      ),
      ollamaBaseUrl: recoverField(
        urlSchema,
        record.ollamaBaseUrl,
        defaults.ollamaBaseUrl
      ),
      ollamaModel: recoverField(
        nonEmptyStringSchema,
        record.ollamaModel,
        defaults.ollamaModel
      ),
      videoEncoder: recoverField(
        videoEncoderSchema,
        record.videoEncoder,
        defaults.videoEncoder
      ),
      defaultExportDir: recoverField(
        nonEmptyStringSchema,
        record.defaultExportDir,
        defaults.defaultExportDir
      ),
      encryptedSecrets,
    };
  } catch {
    return defaults;
  }
}

let settingsUpdateQueue: Promise<void> = Promise.resolve();

export async function updateRuntimeSettings(
  patch: UpdateRuntimeSettingsInput
): Promise<RuntimeSettings> {
  const validated = updateRuntimeSettingsSchema.parse(patch);

  const run = async (): Promise<RuntimeSettings> => {
    const current = await getRuntimeSettings();

    const nextSecrets: EncryptedSecretsMap = { ...current.encryptedSecrets };

    if (validated.geminiApiKey !== undefined) {
      if (
        validated.geminiApiKey === null ||
        validated.geminiApiKey.trim() === ""
      ) {
        delete nextSecrets.geminiApiKey;
      } else {
        nextSecrets.geminiApiKey = await encryptSecret(
          validated.geminiApiKey.trim()
        );
      }
    }

    if (validated.openaiApiKey !== undefined) {
      if (
        validated.openaiApiKey === null ||
        validated.openaiApiKey.trim() === ""
      ) {
        delete nextSecrets.openaiApiKey;
      } else {
        nextSecrets.openaiApiKey = await encryptSecret(
          validated.openaiApiKey.trim()
        );
      }
    }

    const next: RuntimeSettings = {
      transcriptProvider:
        validated.transcriptProvider ?? current.transcriptProvider,
      whisperModel: validated.whisperModel ?? current.whisperModel,
      agentProvider: validated.agentProvider ?? current.agentProvider,
      ollamaBaseUrl: validated.ollamaBaseUrl ?? current.ollamaBaseUrl,
      ollamaModel: validated.ollamaModel ?? current.ollamaModel,
      videoEncoder: validated.videoEncoder ?? current.videoEncoder,
      defaultExportDir: validated.defaultExportDir ?? current.defaultExportDir,
      encryptedSecrets: nextSecrets,
    };

    const { configDir, settingsFile } = getAppPaths();
    fs.mkdirSync(configDir, { recursive: true });
    const tmpFile = path.join(
      configDir,
      `settings.json.${process.pid}.${crypto.randomUUID()}.tmp`
    );

    try {
      fs.writeFileSync(tmpFile, `${JSON.stringify(next, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(tmpFile, settingsFile);
    } catch (err) {
      try {
        fs.rmSync(tmpFile, { force: true });
      } catch {
        // Ignore temp cleanup error
      }
      throw err;
    }

    resetAgentProviderCache();
    return next;
  };

  const next = settingsUpdateQueue.then(run, run);
  settingsUpdateQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function getPublicRuntimeSettings(): Promise<PublicRuntimeSettings> {
  const settings = await getRuntimeSettings();
  const decryptedGemini = settings.encryptedSecrets.geminiApiKey
    ? await decryptSecret(settings.encryptedSecrets.geminiApiKey)
    : "";
  const decryptedOpenai = settings.encryptedSecrets.openaiApiKey
    ? await decryptSecret(settings.encryptedSecrets.openaiApiKey)
    : "";

  const hasGemini = decryptedGemini.length > 0;
  const hasOpenai = decryptedOpenai.length > 0;

  return {
    transcriptProvider: settings.transcriptProvider,
    whisperModel: settings.whisperModel,
    agentProvider: settings.agentProvider,
    ollamaBaseUrl: settings.ollamaBaseUrl,
    ollamaModel: settings.ollamaModel,
    videoEncoder: settings.videoEncoder,
    defaultExportDir: settings.defaultExportDir,
    hasGeminiApiKey: hasGemini,
    ...(hasGemini ? { geminiApiKeyMasked: maskApiKey(decryptedGemini) } : {}),
    hasOpenaiApiKey: hasOpenai,
    ...(hasOpenai ? { openaiApiKeyMasked: maskApiKey(decryptedOpenai) } : {}),
    secretProtectionMode: getSecretProtectionMode(),
  };
}

export async function getDecryptedApiKeys(): Promise<{
  geminiApiKey: string;
  openaiApiKey: string;
}> {
  const settings = await getRuntimeSettings();
  const env = getEnv();

  const fromSettingsGemini = settings.encryptedSecrets.geminiApiKey
    ? await decryptSecret(settings.encryptedSecrets.geminiApiKey)
    : "";
  const fromSettingsOpenai = settings.encryptedSecrets.openaiApiKey
    ? await decryptSecret(settings.encryptedSecrets.openaiApiKey)
    : "";

  return {
    geminiApiKey: fromSettingsGemini || env.GEMINI_API_KEY.trim(),
    openaiApiKey: fromSettingsOpenai || env.OPENAI_API_KEY.trim(),
  };
}
