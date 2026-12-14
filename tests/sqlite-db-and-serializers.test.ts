import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import {
  ensureDatabaseInitialized,
  prisma,
  resetDatabaseInitForTests,
  resolveDatabaseUrl,
} from "@/lib/db";
import { getEnv, resetEnvCache } from "@/lib/env";
import {
  DEFAULT_DEV_RELATIVE_DB_URL,
  getAppPaths,
  normalizeSqliteFileUrl,
  resetPathsCacheForTests,
} from "@/lib/paths";
import {
  parseStringArrayJson,
  serializeAgentTask,
  serializeClipCandidate,
} from "@/lib/serializers";

describe("SQLite zero-touch init, WAL pragmas, JSON arrays, cascade delete, and serializers", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-m1-sqlite-${Date.now()}`);
  const prevDataDir = process.env.CLIPFORGE_DATA_DIR;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevDesktop = process.env.CLIPFORGE_DESKTOP;
  const prevAppData = process.env.APPDATA;
  const prevXdgConfig = process.env.XDG_CONFIG_HOME;

  async function restoreEnvAndResetDb(): Promise<void> {
    await resetDatabaseInitForTests();
    if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
    else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevDesktop === undefined) delete process.env.CLIPFORGE_DESKTOP;
    else process.env.CLIPFORGE_DESKTOP = prevDesktop;
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdgConfig;
    resetEnvCache();
    resetPathsCacheForTests();
  }

  beforeEach(async () => {
    await fsp.mkdir(tempRoot, { recursive: true });
    await resetDatabaseInitForTests();
  });

  after(async () => {
    await restoreEnvAndResetDb();
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it("parseStringArrayJson safely handles arrays, JSON strings, malformed values, and non-strings", () => {
    assert.deepEqual(parseStringArrayJson(["hook", "viral"]), ["hook", "viral"]);
    assert.deepEqual(parseStringArrayJson(["hook", 123, null, "story"]), [
      "hook",
      "story",
    ]);
    assert.deepEqual(parseStringArrayJson('["a","b"]'), ["a", "b"]);
    assert.deepEqual(parseStringArrayJson("   "), []);
    assert.deepEqual(parseStringArrayJson("{not-json"), []);
    assert.deepEqual(parseStringArrayJson('{"a":1}'), []);
    assert.deepEqual(parseStringArrayJson(null), []);
    assert.deepEqual(parseStringArrayJson(undefined), []);
    assert.deepEqual(parseStringArrayJson(42), []);
  });

  it("initializes fresh SQLite DB zero-touch with WAL/NORMAL/FK/busy_timeout, handles JSON round-trip, batch $transaction, and cascade deletes", async () => {
    const isolatedDir = path.join(tempRoot, `db-run-${Date.now()}`);
    process.env.CLIPFORGE_DATA_DIR = isolatedDir;
    delete process.env.DATABASE_URL;
    resetEnvCache();
    resetPathsCacheForTests();

    await ensureDatabaseInitialized();

    const dbFile = path.join(isolatedDir, "db", "clipforge.db");
    assert.equal(fs.existsSync(dbFile), true);

    const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`
    );
    const tableNames = tables.map((t) => t.name);
    for (const expected of [
      "User",
      "Project",
      "SourceVideo",
      "ProcessingJob",
      "TranscriptSegment",
      "ClipCandidate",
      "ClipEdit",
      "RenderOutput",
      "AgentWorkflowRun",
      "AgentTask",
    ]) {
      assert.ok(
        tableNames.includes(expected),
        `Missing expected SQLite table ${expected}`
      );
    }

    const [journalMode] = await prisma.$queryRawUnsafe<
      Array<{ journal_mode: string }>
    >("PRAGMA journal_mode;");
    const [synchronous] = await prisma.$queryRawUnsafe<
      Array<{ synchronous: number | bigint }>
    >("PRAGMA synchronous;");
    const [foreignKeys] = await prisma.$queryRawUnsafe<
      Array<{ foreign_keys: number | bigint }>
    >("PRAGMA foreign_keys;");
    const [busyTimeout] = await prisma.$queryRawUnsafe<
      Array<{ timeout: number | bigint }>
    >("PRAGMA busy_timeout;");

    assert.equal(journalMode.journal_mode.toLowerCase(), "wal");
    assert.equal(Number(synchronous.synchronous), 1);
    assert.equal(Number(foreignKeys.foreign_keys), 1);
    assert.equal(Number(busyTimeout.timeout), 5000);

    // Interactive + batch $transaction + JSON array round-trip
    const user = await prisma.user.create({
      data: {
        email: "sqlite-test@clipforge.local",
        name: "SQLite Tester",
        passwordHash: "hash",
      },
    });

    const project = await prisma.project.create({
      data: {
        userId: user.id,
        title: "SQLite Test Project",
      },
    });

    const [candidate, workflowRun] = await prisma.$transaction([
      prisma.clipCandidate.create({
        data: {
          projectId: project.id,
          title: "Clip 1",
          startSec: 0,
          endSec: 15,
          durationSec: 15,
          transcriptExcerpt: "Hello world",
          selectionReason: "Strong hook",
          score: 90,
          tags: ["hook", "insight"],
        },
      }),
      prisma.agentWorkflowRun.create({
        data: {
          projectId: project.id,
          providerName: "Deterministic",
          providerMode: "deterministic",
        },
      }),
    ]);

    const task = await prisma.agentTask.create({
      data: {
        projectId: project.id,
        workflowRunId: workflowRun.id,
        agentRole: "CLIP_SELECTION",
        taskType: "select_clips",
        dependsOnTaskIds: ["task-prev-1", "task-prev-2"],
      },
    });

    const reloadedCandidate = await prisma.clipCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    const reloadedTask = await prisma.agentTask.findUniqueOrThrow({
      where: { id: task.id },
    });

    const serializedCandidate = serializeClipCandidate(reloadedCandidate);
    const serializedTask = serializeAgentTask(reloadedTask);

    assert.deepEqual(serializedCandidate.tags, ["hook", "insight"]);
    assert.deepEqual(serializedTask.dependsOnTaskIds, [
      "task-prev-1",
      "task-prev-2",
    ]);

    // Verify onDelete: Cascade via foreign_keys = ON
    await prisma.project.delete({ where: { id: project.id } });
    assert.equal(
      await prisma.clipCandidate.count({ where: { projectId: project.id } }),
      0
    );
    assert.equal(
      await prisma.agentTask.count({ where: { projectId: project.id } }),
      0
    );
  });

  it("normalizes RFC-8089 file:/// DB URLs, relative paths, :memory:, rejects empty/root URLs, and honors desktop-mode DB precedence", async () => {
    const fallbackDataDir = path.join(tempRoot, "fallback-data");
    process.env.CLIPFORGE_DATA_DIR = fallbackDataDir;
    delete process.env.CLIPFORGE_DESKTOP;
    resetEnvCache();
    resetPathsCacheForTests();

    // 1. file:/// with query parameters initializes real SQLite WAL DB without ENOENT
    const queryDbPath = path.join(tempRoot, "uri space dir", "probe.db");
    const queryDbUri = `file:///${queryDbPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/ /g, "%20")}?connection_limit=1&mode=rwc`;
    process.env.DATABASE_URL = queryDbUri;
    resetEnvCache();

    const resolvedFromUri = resolveDatabaseUrl();
    assert.equal(
      resolvedFromUri,
      `file:${queryDbPath.replace(/\\/g, "/")}?connection_limit=1&mode=rwc`
    );
    assert.equal(resolvedFromUri.includes("%20"), false);
    assert.equal(getEnv().DATABASE_URL, resolvedFromUri);

    await ensureDatabaseInitialized();
    assert.equal(fs.existsSync(queryDbPath), true);
    const [walCheck] = await prisma.$queryRawUnsafe<
      Array<{ journal_mode: string }>
    >("PRAGMA journal_mode;");
    assert.equal(walCheck.journal_mode.toLowerCase(), "wal");
    await resetDatabaseInitForTests();

    if (process.platform === "win32") {
      assert.deepEqual(
        normalizeSqliteFileUrl("file:///C:/my%20dir/clipforge.db?mode=rwc"),
        {
          url: "file:C:/my dir/clipforge.db?mode=rwc",
          filePath: path.normalize("C:\\my dir\\clipforge.db"),
        }
      );
      assert.deepEqual(
        normalizeSqliteFileUrl("file://localhost/C:/temp/to.db"),
        {
          url: "file:C:/temp/to.db",
          filePath: path.normalize("C:\\temp\\to.db"),
        }
      );
      assert.deepEqual(normalizeSqliteFileUrl("file:C:/temp/to.db"), {
        url: "file:C:/temp/to.db",
        filePath: path.normalize("C:\\temp\\to.db"),
      });
      assert.equal(normalizeSqliteFileUrl("file:///C:/"), null);
    }

    // 2. Relative file: URL resolves relative to cwd and creates parent directory
    const relTarget = path.join(tempRoot, "rel-sub", "rel.db");
    const relFromCwd = path.relative(process.cwd(), relTarget);
    if (!path.isAbsolute(relFromCwd)) {
      process.env.DATABASE_URL = `file:${relFromCwd.replace(/\\/g, "/")}`;
      resetEnvCache();
      const resolvedRel = resolveDatabaseUrl();
      assert.equal(resolvedRel, `file:${relTarget.replace(/\\/g, "/")}`);
      assert.equal(fs.existsSync(path.dirname(relTarget)), true);
    }

    // 3. :memory: URLs are preserved verbatim
    process.env.DATABASE_URL = "file::memory:";
    assert.equal(resolveDatabaseUrl(), "file::memory:");
    process.env.DATABASE_URL = "file::memory:?cache=shared";
    assert.equal(resolveDatabaseUrl(), "file::memory:?cache=shared");

    // 4. Empty/root-only file: URLs are rejected and fall back safely
    assert.equal(normalizeSqliteFileUrl("file://"), null);
    assert.equal(normalizeSqliteFileUrl("file:///"), null);
    assert.equal(normalizeSqliteFileUrl("file:?mode=rwc"), null);
    process.env.DATABASE_URL = "file:///";
    resetEnvCache();
    const expectedFallbackUrl = `file:${getAppPaths().dbFile.replace(/\\/g, "/")}`;
    assert.equal(resolveDatabaseUrl(), expectedFallbackUrl);
    assert.equal(getEnv().DATABASE_URL, expectedFallbackUrl);

    // 5. Desktop-mode precedence overrides default relative dev DATABASE_URL
    delete process.env.CLIPFORGE_DATA_DIR;
    const fakeAppData = path.join(tempRoot, "desktop-appdata");
    process.env.CLIPFORGE_DESKTOP = "1";
    process.env.APPDATA = fakeAppData;
    process.env.XDG_CONFIG_HOME = fakeAppData;
    process.env.DATABASE_URL = DEFAULT_DEV_RELATIVE_DB_URL;
    resetEnvCache();
    resetPathsCacheForTests();

    const expectedDesktopDb = `file:${path.join(fakeAppData, "ClipForge", "db", "clipforge.db").replace(/\\/g, "/")}`;
    assert.equal(getEnv().DATABASE_URL, expectedDesktopDb);
    assert.equal(resolveDatabaseUrl(), expectedDesktopDb);
  });
});
