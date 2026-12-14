import fs from "node:fs";
import { getAppPaths, getKnownSecretLiterals } from "./paths";

type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  service?: string;
  event: string;
  projectId?: string;
  jobId?: string;
  candidateId?: string;
  renderOutputId?: string;
  userId?: string;
  [key: string]: unknown;
}

export interface LoggerConfig {
  maxBytes: number;
  maxBackups: number;
  disableFile: boolean;
}

const DEFAULT_LOGGER_CONFIG: LoggerConfig = {
  maxBytes: 5 * 1024 * 1024,
  maxBackups: 5,
  disableFile: false,
};

const loggerConfig: LoggerConfig = { ...DEFAULT_LOGGER_CONFIG };

export function configureLoggerForTests(
  overrides: Partial<LoggerConfig>
): void {
  if (typeof overrides.maxBytes === "number" && overrides.maxBytes > 0) {
    loggerConfig.maxBytes = overrides.maxBytes;
  }
  if (typeof overrides.maxBackups === "number" && overrides.maxBackups >= 0) {
    loggerConfig.maxBackups = overrides.maxBackups;
  }
  if (typeof overrides.disableFile === "boolean") {
    loggerConfig.disableFile = overrides.disableFile;
  }
}

export function resetLoggerConfigForTests(): void {
  loggerConfig.maxBytes = DEFAULT_LOGGER_CONFIG.maxBytes;
  loggerConfig.maxBackups = DEFAULT_LOGGER_CONFIG.maxBackups;
  loggerConfig.disableFile = DEFAULT_LOGGER_CONFIG.disableFile;
}

const PRESERVED_KEY_FIELDS = new Set([
  "storageKey",
  "idempotencyKey",
  "sidecarSubtitleKey",
  "thumbnailKey",
  "extractedAudioKey",
  "subtitleStorageKey",
]);

const EXACT_SENSITIVE_KEYS = new Set([
  "auth",
  "key",
  "geminiapikey",
  "openaiapikey",
  "authsecret",
  "storagesigningsecret",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
  "bearer",
  "cookie",
  "set-cookie",
  "privatekey",
  "private_key",
  "accesskeyid",
  "access_key_id",
  "secretaccesskey",
  "secret_access_key",
  "clipforgedesktoptoken",
  "clipforge_desktop_token",
]);

const SENSITIVE_KEY_SUFFIX_PATTERN =
  /(?:^|_|-)(?:password|passwd|secret|token|apikey|api_key|authorization|bearer|private_key|access_key_id|secret_access_key|cookie)$/i;

const SENSITIVE_CAMEL_SUFFIX_PATTERN =
  /(?:ApiKey|AuthSecret|SigningSecret|SecretKey|AccessKey|PrivateKey)$/;

const SECRET_ENV_LITERAL_VARS = [
  "AUTH_SECRET",
  "STORAGE_SIGNING_SECRET",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "S3_SECRET_ACCESS_KEY",
  "CLIPFORGE_DESKTOP_TOKEN",
] as const;

function isSensitiveKey(key: string): boolean {
  if (PRESERVED_KEY_FIELDS.has(key)) return false;
  if (EXACT_SENSITIVE_KEYS.has(key.toLowerCase())) return true;
  if (SENSITIVE_KEY_SUFFIX_PATTERN.test(key)) return true;
  if (SENSITIVE_CAMEL_SUFFIX_PATTERN.test(key)) return true;
  return false;
}

function redactString(raw: string): string {
  let out = raw;

  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED]");
  out = out.replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]");
  out = out.replace(/\bAQ\.[A-Za-z0-9._+/=-]{16,}/g, "[REDACTED]");
  out = out.replace(
    /([?&](?:api_key|key|token|secret|sig|access_token)=)[^&\s]+/gi,
    "$1[REDACTED]"
  );
  out = out.replace(
    /(https?:\/\/[^:\s/]+:)[^@\s]+(@)/gi,
    "$1[REDACTED]$2"
  );

  for (const envName of SECRET_ENV_LITERAL_VARS) {
    const val = process.env[envName];
    if (val && val.length >= 8 && out.includes(val)) {
      out = out.split(val).join("[REDACTED]");
    }
  }

  for (const val of getKnownSecretLiterals()) {
    if (val.length >= 8 && out.includes(val)) {
      out = out.split(val).join("[REDACTED]");
    }
  }

  return out;
}

export function redactLogValue(
  value: unknown,
  seen = new WeakSet<object>()
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  try {
    if (value instanceof Error) {
      return {
        name: value.name,
        message: redactString(value.message),
        ...(value.stack ? { stack: redactString(value.stack) } : {}),
      };
    }

    if (Array.isArray(value)) {
      return value.map((item) => redactLogValue(item, seen));
    }

    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (isSensitiveKey(k)) {
        out[k] = v === undefined || v === null || v === "" ? v : "[REDACTED]";
      } else {
        out[k] = redactLogValue(v, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function appendToRotatingLogFile(line: string): void {
  if (loggerConfig.disableFile) return;

  try {
    const { logFile } = getAppPaths();
    const entryBytes = Buffer.byteLength(`${line}\n`, "utf8");

    let currentSize = 0;
    try {
      if (fs.existsSync(logFile)) {
        currentSize = fs.statSync(logFile).size;
      }
    } catch {
      currentSize = 0;
    }

    if (currentSize > 0 && currentSize + entryBytes > loggerConfig.maxBytes) {
      if (loggerConfig.maxBackups <= 0) {
        fs.rmSync(logFile, { force: true });
      } else {
        fs.rmSync(`${logFile}.${loggerConfig.maxBackups}`, { force: true });
        for (let i = loggerConfig.maxBackups - 1; i >= 1; i--) {
          const src = `${logFile}.${i}`;
          const dst = `${logFile}.${i + 1}`;
          if (fs.existsSync(/*turbopackIgnore: true*/ src)) {
            fs.renameSync(/*turbopackIgnore: true*/ src, dst);
          }
        }
        if (fs.existsSync(logFile)) {
          fs.renameSync(logFile, `${logFile}.1`);
        }
      }
    }

    fs.appendFileSync(logFile, `${line}\n`, "utf8");
  } catch {
    // Read-only or locked log file must never crash the application
  }
}

function writeLog(level: LogLevel, context: LogContext): void {
  const rawEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: context.service ?? "clipforge-web",
    ...context,
  };
  const redactedEntry = redactLogValue(rawEntry);
  const line = JSON.stringify(redactedEntry);

  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }

  appendToRotatingLogFile(line);
}

export const logger = {
  debug(context: LogContext): void {
    if (process.env.NODE_ENV !== "production") {
      writeLog("debug", context);
    }
  },
  info(context: LogContext): void {
    writeLog("info", context);
  },
  warn(context: LogContext): void {
    writeLog("warn", context);
  },
  error(context: LogContext): void {
    writeLog("error", context);
  },
};

export type ServiceLogContext = Omit<LogContext, "service"> & {
  event: string;
};

export function createServiceLogger(service: string) {
  return {
    debug: (ctx: ServiceLogContext) => logger.debug({ service, ...ctx }),
    info: (ctx: ServiceLogContext) => logger.info({ service, ...ctx }),
    warn: (ctx: ServiceLogContext) => logger.warn({ service, ...ctx }),
    error: (ctx: ServiceLogContext) => logger.error({ service, ...ctx }),
  };
}
