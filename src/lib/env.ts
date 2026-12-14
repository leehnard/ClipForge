import { z } from "zod";
import {
  DEFAULT_DEV_RELATIVE_DB_URL,
  ensurePersistentSecrets,
  getAppPaths,
  isDesktopMode,
  isPlaceholderOrWeakSecret,
  normalizeSqliteFileUrl,
  resetPathsCacheForTests,
} from "./paths";

export interface ServerEnv {
  NODE_ENV: "development" | "test" | "production";
  CLIPFORGE_DATA_DIR: string;
  DATABASE_URL: string;
  APP_BASE_URL: string;
  AUTH_SECRET: string;
  ENABLE_DEMO_AUTH: boolean;

  STORAGE_DRIVER: "local" | "s3";
  STORAGE_LOCAL_ROOT: string;
  STORAGE_SIGNING_SECRET: string;

  S3_BUCKET: string;
  S3_REGION: string;
  S3_ENDPOINT: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  S3_FORCE_PATH_STYLE: boolean;

  MAX_UPLOAD_SIZE_MB: number;
  MAX_VIDEO_DURATION_SEC: number;

  TRANSCRIPT_PROVIDER: "whisper-local" | "dev" | "gemini" | "openai";
  WHISPER_MODEL: "tiny" | "base" | "small";
  GEMINI_TRANSCRIBE_MODEL: string;
  OPENAI_API_KEY: string;
  OPENAI_TRANSCRIBE_MODEL: string;

  AI_ANALYSIS_PROVIDER: "heuristic" | "gemini" | "vertex";
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
  GOOGLE_CLOUD_PROJECT: string;
  GOOGLE_CLOUD_LOCATION: string;

  AGENT_PROVIDER:
    | "auto"
    | "antigravity-sdk"
    | "local-ollama"
    | "deterministic"
    | "gemini";
  ANTIGRAVITY_PYTHON_PATH: string;
  ANTIGRAVITY_BACKEND: "ollama" | "litert" | "vertex" | "gemini";
  ANTIGRAVITY_LITERT_MODEL_PATH: string;
  OLLAMA_BASE_URL: string;
  OLLAMA_MODEL: string;

  FFMPEG_PATH: string;
  FFPROBE_PATH: string;
}

const nodeEnvSchema = z.enum(["development", "test", "production"]);
const boolStringSchema = z
  .enum(["true", "false"])
  .transform((v) => v === "true");
const storageDriverSchema = z.enum(["local", "s3"]);
const transcriptProviderSchema = z.enum([
  "whisper-local",
  "dev",
  "gemini",
  "openai",
]);
const whisperModelSchema = z.enum(["tiny", "base", "small"]);
const aiAnalysisProviderSchema = z.enum(["heuristic", "gemini", "vertex"]);
const agentProviderSchema = z.enum([
  "auto",
  "antigravity-sdk",
  "local-ollama",
  "deterministic",
  "gemini",
]);
const antigravityBackendSchema = z.enum([
  "ollama",
  "litert",
  "vertex",
  "gemini",
]);
const urlSchema = z.string().url();
const maxUploadMbSchema = z.coerce.number().int().positive().max(4096);
const maxVideoSecSchema = z.coerce.number().int().positive().max(28800);

function nonEmpty(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function safeField<T>(
  key: string,
  raw: string | undefined,
  schema: z.ZodType<T>,
  fallback: T,
  warnings: string[],
  warningMessage?: string
): T {
  const trimmed = nonEmpty(raw);
  if (trimmed === undefined) {
    return fallback;
  }
  const parsed = schema.safeParse(trimmed);
  if (parsed.success) {
    return parsed.data;
  }
  warnings.push(
    warningMessage ??
      `Invalid ${key} configuration; falling back to default (${String(fallback)}).`
  );
  return fallback;
}

function safeString(raw: string | undefined, fallback: string): string {
  return nonEmpty(raw) ?? fallback;
}

let cachedEnv: ServerEnv | null = null;
let cachedWarnings: string[] = [];

export function getEnv(): ServerEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const warnings: string[] = [];
  const paths = getAppPaths();
  const defaultSqliteUrl = `file:${paths.dbFile.replace(/\\/g, "/")}`;

  const rawDbUrl = nonEmpty(process.env.DATABASE_URL);
  const hasCustomDataDir = Boolean(nonEmpty(process.env.CLIPFORGE_DATA_DIR));
  const useManagedDataDir = hasCustomDataDir || isDesktopMode();
  let databaseUrl = defaultSqliteUrl;
  if (rawDbUrl) {
    if (rawDbUrl.startsWith("file:")) {
      if (!(useManagedDataDir && rawDbUrl === DEFAULT_DEV_RELATIVE_DB_URL)) {
        const normalized = normalizeSqliteFileUrl(rawDbUrl);
        if (normalized) {
          databaseUrl = normalized.url;
        } else {
          warnings.push(
            "DATABASE_URL is not a valid SQLite file: path; falling back to local SQLite database."
          );
        }
      }
    } else {
      warnings.push(
        "DATABASE_URL is not a SQLite file: URL; falling back to local SQLite database."
      );
    }
  }

  const rawAuthSecret = nonEmpty(process.env.AUTH_SECRET);
  const rawStorageSecret = nonEmpty(process.env.STORAGE_SIGNING_SECRET);

  const authSecretValid =
    rawAuthSecret !== undefined && !isPlaceholderOrWeakSecret(rawAuthSecret);
  const storageSecretValid =
    rawStorageSecret !== undefined &&
    !isPlaceholderOrWeakSecret(rawStorageSecret);

  if (rawAuthSecret !== undefined && !authSecretValid) {
    warnings.push(
      "AUTH_SECRET in environment is weak or a placeholder; using auto-generated persistent secret."
    );
  }
  if (rawStorageSecret !== undefined && !storageSecretValid) {
    warnings.push(
      "STORAGE_SIGNING_SECRET in environment is weak or a placeholder; using auto-generated persistent secret."
    );
  }

  let authSecret = authSecretValid ? rawAuthSecret : "";
  let storageSigningSecret = storageSecretValid ? rawStorageSecret : "";

  if (!authSecretValid || !storageSecretValid) {
    const persistent = ensurePersistentSecrets(paths.configDir);
    if (!authSecretValid) authSecret = persistent.authSecret;
    if (!storageSecretValid) {
      storageSigningSecret = persistent.storageSigningSecret;
    }
    if (persistent.warning) {
      warnings.push(persistent.warning);
    }
  }

  const env: ServerEnv = {
    NODE_ENV: safeField(
      "NODE_ENV",
      process.env.NODE_ENV,
      nodeEnvSchema,
      "development",
      warnings
    ),
    CLIPFORGE_DATA_DIR: paths.root,
    DATABASE_URL: databaseUrl,
    APP_BASE_URL: safeField(
      "APP_BASE_URL",
      process.env.APP_BASE_URL,
      urlSchema,
      "http://localhost:3000",
      warnings,
      'Invalid APP_BASE_URL configuration; falling back to "http://localhost:3000".'
    ),
    AUTH_SECRET: authSecret,
    ENABLE_DEMO_AUTH: safeField(
      "ENABLE_DEMO_AUTH",
      process.env.ENABLE_DEMO_AUTH,
      boolStringSchema,
      true,
      warnings
    ),

    STORAGE_DRIVER: safeField(
      "STORAGE_DRIVER",
      process.env.STORAGE_DRIVER,
      storageDriverSchema,
      "local",
      warnings
    ),
    STORAGE_LOCAL_ROOT: safeString(
      process.env.STORAGE_LOCAL_ROOT,
      paths.storageDir
    ),
    STORAGE_SIGNING_SECRET: storageSigningSecret,

    S3_BUCKET: process.env.S3_BUCKET ?? "",
    S3_REGION: safeString(process.env.S3_REGION, "us-east-1"),
    S3_ENDPOINT: process.env.S3_ENDPOINT ?? "",
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID ?? "",
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY ?? "",
    S3_FORCE_PATH_STYLE: safeField(
      "S3_FORCE_PATH_STYLE",
      process.env.S3_FORCE_PATH_STYLE,
      boolStringSchema,
      false,
      warnings
    ),

    MAX_UPLOAD_SIZE_MB: safeField(
      "MAX_UPLOAD_SIZE_MB",
      process.env.MAX_UPLOAD_SIZE_MB,
      maxUploadMbSchema,
      500,
      warnings
    ),
    MAX_VIDEO_DURATION_SEC: safeField(
      "MAX_VIDEO_DURATION_SEC",
      process.env.MAX_VIDEO_DURATION_SEC,
      maxVideoSecSchema,
      7200,
      warnings
    ),

    TRANSCRIPT_PROVIDER: safeField(
      "TRANSCRIPT_PROVIDER",
      process.env.TRANSCRIPT_PROVIDER,
      transcriptProviderSchema,
      "whisper-local",
      warnings,
      'Invalid TRANSCRIPT_PROVIDER configuration; falling back to "whisper-local".'
    ),
    WHISPER_MODEL: safeField(
      "WHISPER_MODEL",
      process.env.WHISPER_MODEL,
      whisperModelSchema,
      "base",
      warnings
    ),
    GEMINI_TRANSCRIBE_MODEL: safeString(
      process.env.GEMINI_TRANSCRIBE_MODEL,
      "gemini-3.5-transcribe"
    ),
    OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? "",
    OPENAI_TRANSCRIBE_MODEL: safeString(
      process.env.OPENAI_TRANSCRIBE_MODEL,
      "whisper-1"
    ),

    AI_ANALYSIS_PROVIDER: safeField(
      "AI_ANALYSIS_PROVIDER",
      process.env.AI_ANALYSIS_PROVIDER,
      aiAnalysisProviderSchema,
      "heuristic",
      warnings
    ),
    GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "",
    GEMINI_MODEL: safeString(process.env.GEMINI_MODEL, "gemini-3.8-flash"),
    GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT ?? "",
    GOOGLE_CLOUD_LOCATION: safeString(
      process.env.GOOGLE_CLOUD_LOCATION,
      "us-central1"
    ),

    AGENT_PROVIDER: safeField(
      "AGENT_PROVIDER",
      process.env.AGENT_PROVIDER,
      agentProviderSchema,
      "auto",
      warnings
    ),
    ANTIGRAVITY_PYTHON_PATH: safeString(
      process.env.ANTIGRAVITY_PYTHON_PATH,
      "python"
    ),
    ANTIGRAVITY_BACKEND: safeField(
      "ANTIGRAVITY_BACKEND",
      process.env.ANTIGRAVITY_BACKEND,
      antigravityBackendSchema,
      "ollama",
      warnings
    ),
    ANTIGRAVITY_LITERT_MODEL_PATH:
      process.env.ANTIGRAVITY_LITERT_MODEL_PATH ?? "",
    OLLAMA_BASE_URL: safeField(
      "OLLAMA_BASE_URL",
      process.env.OLLAMA_BASE_URL,
      urlSchema,
      "http://127.0.0.1:11434",
      warnings,
      'Invalid OLLAMA_BASE_URL configuration; falling back to "http://127.0.0.1:11434".'
    ),
    OLLAMA_MODEL: safeString(process.env.OLLAMA_MODEL, "gemma4:latest"),

    FFMPEG_PATH: process.env.FFMPEG_PATH ?? "",
    FFPROBE_PATH: process.env.FFPROBE_PATH ?? "",
  };

  cachedEnv = env;
  cachedWarnings = warnings;
  return env;
}

export function getEnvWarnings(): string[] {
  if (!cachedEnv) {
    getEnv();
  }
  return [...cachedWarnings];
}

export function resetEnvCache(): void {
  cachedEnv = null;
  cachedWarnings = [];
  resetPathsCacheForTests();
}
