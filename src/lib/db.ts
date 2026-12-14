import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import {
  ensureSchemaColumns,
  SQLITE_BOOTSTRAP_STATEMENTS,
  SQLITE_POST_MIGRATION_STATEMENTS,
} from "./db-schema";
import {
  DEFAULT_DEV_RELATIVE_DB_URL,
  getAppPaths,
  isDesktopMode,
  normalizeSqliteFileUrl,
} from "./paths";

const globalForPrisma = globalThis as unknown as {
  __clipforgeBasePrisma?: PrismaClient;
  __clipforgeExtendedPrisma?: PrismaClient;
  __clipforgeDbUrl?: string;
  __clipforgeDbInitPromises?: Map<string, Promise<void>>;
};

function getInitPromisesMap(): Map<string, Promise<void>> {
  if (!globalForPrisma.__clipforgeDbInitPromises) {
    globalForPrisma.__clipforgeDbInitPromises = new Map();
  }
  return globalForPrisma.__clipforgeDbInitPromises;
}

export function resolveDatabaseUrl(): string {
  const rawEnvUrl = process.env.DATABASE_URL?.trim();
  const hasCustomDataDir = Boolean(process.env.CLIPFORGE_DATA_DIR?.trim());
  const useManagedDataDir = hasCustomDataDir || isDesktopMode();

  if (
    rawEnvUrl &&
    rawEnvUrl.startsWith("file:") &&
    !(useManagedDataDir && rawEnvUrl === DEFAULT_DEV_RELATIVE_DB_URL)
  ) {
    const normalized = normalizeSqliteFileUrl(rawEnvUrl);
    if (normalized) {
      if (normalized.filePath) {
        fs.mkdirSync(path.dirname(normalized.filePath), { recursive: true });
      }
      return normalized.url;
    }
  }

  const dbFile = getAppPaths().dbFile;
  const resolvedUrl = `file:${dbFile.replace(/\\/g, "/")}`;
  process.env.DATABASE_URL = resolvedUrl;
  return resolvedUrl;
}

function getOrCreateClients(): {
  dbUrl: string;
  base: PrismaClient;
  extended: PrismaClient;
} {
  const dbUrl = resolveDatabaseUrl();
  if (
    globalForPrisma.__clipforgeBasePrisma &&
    globalForPrisma.__clipforgeExtendedPrisma &&
    globalForPrisma.__clipforgeDbUrl === dbUrl
  ) {
    return {
      dbUrl,
      base: globalForPrisma.__clipforgeBasePrisma,
      extended: globalForPrisma.__clipforgeExtendedPrisma,
    };
  }

  if (
    globalForPrisma.__clipforgeBasePrisma &&
    globalForPrisma.__clipforgeDbUrl !== dbUrl
  ) {
    void globalForPrisma.__clipforgeBasePrisma.$disconnect().catch(() => {});
  }

  const base = new PrismaClient({
    datasources: { db: { url: dbUrl } },
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

  const extended = base.$extends({
    query: {
      $allOperations({ args, query }) {
        return ensureDatabaseInitialized().then(() => query(args));
      },
    },
  }) as unknown as PrismaClient;

  globalForPrisma.__clipforgeBasePrisma = base;
  globalForPrisma.__clipforgeExtendedPrisma = extended;
  globalForPrisma.__clipforgeDbUrl = dbUrl;

  return { dbUrl, base, extended };
}

export async function ensureDatabaseInitialized(): Promise<void> {
  const { dbUrl, base } = getOrCreateClients();
  const initPromises = getInitPromisesMap();

  const existing = initPromises.get(dbUrl);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    await base.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
    await base.$queryRawUnsafe("PRAGMA synchronous = NORMAL;");
    await base.$queryRawUnsafe("PRAGMA foreign_keys = ON;");
    await base.$queryRawUnsafe("PRAGMA busy_timeout = 5000;");

    for (const stmt of SQLITE_BOOTSTRAP_STATEMENTS) {
      await base.$executeRawUnsafe(stmt);
    }

    await ensureSchemaColumns(base);

    for (const stmt of SQLITE_POST_MIGRATION_STATEMENTS) {
      await base.$executeRawUnsafe(stmt);
    }
  })().catch((err) => {
    initPromises.delete(dbUrl);
    throw err;
  });

  initPromises.set(dbUrl, promise);
  return promise;
}

export async function resetDatabaseInitForTests(): Promise<void> {
  getInitPromisesMap().clear();
  if (globalForPrisma.__clipforgeBasePrisma) {
    await globalForPrisma.__clipforgeBasePrisma.$disconnect().catch(() => {});
  }
  globalForPrisma.__clipforgeBasePrisma = undefined;
  globalForPrisma.__clipforgeExtendedPrisma = undefined;
  globalForPrisma.__clipforgeDbUrl = undefined;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getOrCreateClients().extended;
    const value = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
