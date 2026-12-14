import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_DEV_RELATIVE_DB_URL =
  "file:./.clipforge-data/db/clipforge.db";

export interface NormalizedSqliteFileUrl {
  url: string;
  filePath: string | null;
}

export function normalizeSqliteFileUrl(
  rawUrl: string
): NormalizedSqliteFileUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("file:")) {
    return null;
  }

  const withoutPrefix = trimmed.slice("file:".length);
  const queryIdx = withoutPrefix.indexOf("?");
  const rawFilePart =
    queryIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, queryIdx);
  const querySuffix = queryIdx === -1 ? "" : withoutPrefix.slice(queryIdx);

  if (!rawFilePart) {
    return null;
  }

  if (rawFilePart === ":memory:") {
    return { url: trimmed, filePath: null };
  }

  let resolvedFile: string;
  if (
    rawFilePart.startsWith("/") ||
    /^[A-Za-z]:(?:[\\/]|$)/.test(rawFilePart)
  ) {
    try {
      resolvedFile = fileURLToPath(new URL(trimmed));
    } catch {
      const stripped = rawFilePart
        .replace(/^\/\/localhost(?=\/)/i, "")
        .replace(/^\/+([A-Za-z]:)/, "$1");
      if (!stripped || /^\/+$/.test(stripped)) {
        return null;
      }
      resolvedFile = path.isAbsolute(stripped)
        ? path.normalize(stripped)
        : path.resolve(/*turbopackIgnore: true*/ process.cwd(), stripped);
    }
  } else {
    resolvedFile = path.resolve(
      /*turbopackIgnore: true*/ process.cwd(),
      rawFilePart
    );
  }

  if (!resolvedFile || resolvedFile === path.dirname(resolvedFile)) {
    return null;
  }

  return {
    url: `file:${resolvedFile.replace(/\\/g, "/")}${querySuffix}`,
    filePath: resolvedFile,
  };
}

export interface AppPaths {
  root: string;
  dbDir: string;
  dbFile: string;
  storageDir: string;
  whisperModelsDir: string;
  configDir: string;
  logsDir: string;
  logFile: string;
  settingsFile: string;
  secretsFile: string;
}

export interface PersistentSecrets {
  authSecret: string;
  storageSigningSecret: string;
}

export interface EnsurePersistentSecretsResult extends PersistentSecrets {
  persisted: boolean;
  warning?: string;
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "replace-with-local-dev-auth-secret-32chars",
  "replace-with-local-dev-storage-secret-32chars",
  "clipforge-local-dev-auth-secret-32chars",
  "clipforge-local-dev-storage-secret-32",
]);

const globalForPaths = globalThis as unknown as {
  __clipforgeEphemeralSecrets?: Map<string, PersistentSecrets>;
  __clipforgeKnownSecrets?: Set<string>;
};

function getEphemeralSecretsCache(): Map<string, PersistentSecrets> {
  if (!globalForPaths.__clipforgeEphemeralSecrets) {
    globalForPaths.__clipforgeEphemeralSecrets = new Map();
  }
  return globalForPaths.__clipforgeEphemeralSecrets;
}

function getKnownSecretsSet(): Set<string> {
  if (!globalForPaths.__clipforgeKnownSecrets) {
    globalForPaths.__clipforgeKnownSecrets = new Set();
  }
  return globalForPaths.__clipforgeKnownSecrets;
}

export function registerKnownSecretLiteral(secret: string | undefined): void {
  if (typeof secret !== "string") return;
  const trimmed = secret.trim();
  if (trimmed.length >= 8) {
    getKnownSecretsSet().add(trimmed);
  }
}

export function getKnownSecretLiterals(): string[] {
  return Array.from(getKnownSecretsSet());
}

export function isDesktopMode(): boolean {
  const versions = process.versions as NodeJS.ProcessVersions & {
    electron?: string;
  };
  return (
    Boolean(versions.electron) ||
    process.env.CLIPFORGE_DESKTOP === "1" ||
    process.env.CLIPFORGE_DESKTOP === "true"
  );
}

export function resolveDataDir(): string {
  const override = process.env.CLIPFORGE_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }

  if (isDesktopMode()) {
    if (process.platform === "win32") {
      const appData =
        process.env.APPDATA?.trim() ||
        path.join(os.homedir(), "AppData", "Roaming");
      return path.join(appData, "ClipForge");
    }
    if (process.platform === "darwin") {
      return path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "ClipForge"
      );
    }
    const xdgConfig =
      process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
    return path.join(xdgConfig, "ClipForge");
  }

  return path.resolve(process.cwd(), ".clipforge-data");
}

function ensureDirSyncSafe(dirPath: string): void {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch {
    // Handled gracefully by downstream callers (ensurePersistentSecrets / logger)
  }
}

export function getAppPaths(): AppPaths {
  const root = resolveDataDir();
  const dbDir = path.join(root, "db");
  const storageDir = path.join(root, "storage");
  const whisperModelsDir = path.join(root, "models", "whisper");
  const configDir = path.join(root, "config");
  const logsDir = path.join(root, "logs");

  ensureDirSyncSafe(root);
  ensureDirSyncSafe(dbDir);
  ensureDirSyncSafe(storageDir);
  ensureDirSyncSafe(whisperModelsDir);
  ensureDirSyncSafe(configDir);
  ensureDirSyncSafe(logsDir);

  return {
    root,
    dbDir,
    dbFile: path.join(dbDir, "clipforge.db"),
    storageDir,
    whisperModelsDir,
    configDir,
    logsDir,
    logFile: path.join(logsDir, "clipforge.log"),
    settingsFile: path.join(configDir, "settings.json"),
    secretsFile: path.join(configDir, "secrets.json"),
  };
}

export function isPlaceholderOrWeakSecret(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (trimmed.length < 16) return true;
  const lower = trimmed.toLowerCase();
  if (KNOWN_PLACEHOLDER_SECRETS.has(lower)) return true;
  if (
    lower.startsWith("replace-with-") ||
    lower.startsWith("changeme") ||
    lower.includes("placeholder")
  ) {
    return true;
  }
  return false;
}

function isPersistedSecretValid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= 32 &&
    !isPlaceholderOrWeakSecret(value)
  );
}

function generateRandomSecretHex(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function ensurePersistentSecrets(
  configDir: string
): EnsurePersistentSecretsResult {
  const resolvedConfigDir = path.resolve(configDir);
  const secretsFile = path.join(resolvedConfigDir, "secrets.json");

  let existingAuth: string | undefined;
  let existingStorage: string | undefined;

  try {
    if (fs.existsSync(secretsFile)) {
      const raw = fs.readFileSync(secretsFile, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        if (isPersistedSecretValid(record.authSecret)) {
          existingAuth = record.authSecret.trim();
        }
        if (isPersistedSecretValid(record.storageSigningSecret)) {
          existingStorage = record.storageSigningSecret.trim();
        }
      }
    }
  } catch {
    // Malformed or unreadable secrets.json will be regenerated below
  }

  if (existingAuth && existingStorage) {
    registerKnownSecretLiteral(existingAuth);
    registerKnownSecretLiteral(existingStorage);
    return {
      authSecret: existingAuth,
      storageSigningSecret: existingStorage,
      persisted: true,
    };
  }

  const ephemeralCache = getEphemeralSecretsCache();
  const cachedEphemeral = ephemeralCache.get(resolvedConfigDir);

  const nextSecrets: PersistentSecrets = {
    authSecret:
      existingAuth ?? cachedEphemeral?.authSecret ?? generateRandomSecretHex(),
    storageSigningSecret:
      existingStorage ??
      cachedEphemeral?.storageSigningSecret ??
      generateRandomSecretHex(),
  };

  registerKnownSecretLiteral(nextSecrets.authSecret);
  registerKnownSecretLiteral(nextSecrets.storageSigningSecret);

  const tmpFile = path.join(
    resolvedConfigDir,
    `secrets.json.${process.pid}.${crypto.randomUUID()}.tmp`
  );

  try {
    fs.mkdirSync(resolvedConfigDir, { recursive: true });
    fs.writeFileSync(
      tmpFile,
      `${JSON.stringify(nextSecrets, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 }
    );
    fs.renameSync(tmpFile, secretsFile);
    return {
      ...nextSecrets,
      persisted: true,
    };
  } catch {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // Ignore cleanup errors
    }
    ephemeralCache.set(resolvedConfigDir, nextSecrets);
    return {
      ...nextSecrets,
      persisted: false,
      warning:
        "Unable to write config/secrets.json; using ephemeral session secrets.",
    };
  }
}

export function resetPathsCacheForTests(): void {
  getEphemeralSecretsCache().clear();
  getKnownSecretsSet().clear();
}
