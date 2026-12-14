import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { POST as importLocalPost } from "@/app/api/projects/[id]/import-local/route";
import { ensurePersonalCreatorUser } from "@/lib/auth/local-auth";
import {
  ensureDatabaseInitialized,
  prisma,
  resetDatabaseInitForTests,
} from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { resetPathsCacheForTests } from "@/lib/paths";
import { resetWorkerHostForTests } from "@/lib/queue/worker-host";
import { LocalStorageAdapter } from "@/lib/storage/local-adapter";

describe("Zero-copy local media import and path security", () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `clipforge-zerocopy-test-${Date.now()}`
  );
  let seq = 0;

  const prevDataDir = process.env.CLIPFORGE_DATA_DIR;
  const prevDisableWorker = process.env.CLIPFORGE_DISABLE_WORKER;

  beforeEach(async () => {
    seq += 1;
    await resetWorkerHostForTests();
    await resetDatabaseInitForTests();

    const dataDir = path.join(tempRoot, `run-${seq}`);
    await fsp.mkdir(dataDir, { recursive: true });
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    process.env.CLIPFORGE_DISABLE_WORKER = "1";
    resetEnvCache();
    resetPathsCacheForTests();
    await ensureDatabaseInitialized();
  });

  after(async () => {
    await resetWorkerHostForTests();
    await resetDatabaseInitForTests();
    if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
    else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
    if (prevDisableWorker === undefined) {
      delete process.env.CLIPFORGE_DISABLE_WORKER;
    } else {
      process.env.CLIPFORGE_DISABLE_WORKER = prevDisableWorker;
    }
    resetEnvCache();
    resetPathsCacheForTests();
    await fsp.rm(tempRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  it("references external video without copying bytes, streams byte ranges, and preserves external file on delete", async () => {
    const storageDir = path.join(tempRoot, "storage-unit");
    const externalDir = path.join(tempRoot, "external-media");
    await fsp.mkdir(externalDir, { recursive: true });

    const externalFile = path.join(externalDir, "source-recording.mp4");
    const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    await fsp.writeFile(externalFile, payload);

    const adapter = new LocalStorageAdapter(storageDir);
    const key = "projects/p1/source/clip.mp4";
    const stored = await adapter.registerLocalFile(externalFile, key, false);

    assert.equal(stored.key, key);
    assert.equal(stored.sizeBytes, payload.length);

    // Zero-copy: binary video was NOT duplicated into storageDir
    assert.equal(fs.existsSync(path.join(storageDir, key)), false);
    assert.equal(
      fs.existsSync(path.join(storageDir, `${key}.localref.json`)),
      true
    );

    const resolvedPath = await adapter.resolveReadableLocalPath(key);
    assert.equal(resolvedPath, path.resolve(externalFile));

    const range = await adapter.getObjectStream(key, { start: 10, end: 19 });
    const chunks: Buffer[] = [];
    for await (const c of range.stream) {
      chunks.push(Buffer.from(c));
    }
    assert.equal(Buffer.concat(chunks).toString("utf8"), "ABCDEFGHIJ");

    // Deleting storage object removes only pointer, never user's external file
    await adapter.deleteObject(key);
    assert.equal(await adapter.headObject(key), null);
    assert.equal(fs.existsSync(externalFile), true);
  });

  it("copies video into storage when copyToLibrary=true and rejects invalid/relative/disallowed paths", async () => {
    const storageDir = path.join(tempRoot, "storage-copy");
    const externalDir = path.join(tempRoot, "external-copy");
    await fsp.mkdir(externalDir, { recursive: true });

    const externalFile = path.join(externalDir, "copied.mp4");
    await fsp.writeFile(externalFile, Buffer.from("copied-mp4-bytes"));

    const adapter = new LocalStorageAdapter(storageDir);
    await adapter.registerLocalFile(externalFile, "projects/p2/source/v.mp4", true);
    assert.equal(
      fs.existsSync(path.join(storageDir, "projects/p2/source/v.mp4")),
      true
    );

    await assert.rejects(() =>
      adapter.registerLocalFile("relative/path.mp4", "projects/p2/source/bad.mp4", false)
    );
    await assert.rejects(() =>
      adapter.registerLocalFile(
        `${externalFile}\0.mp4`,
        "projects/p2/source/null.mp4",
        false
      )
    );
  });

  it("validates /api/projects/[id]/import-local path security and creates zero-copy SourceVideo + QUEUED job", async () => {
    const user = await ensurePersonalCreatorUser();
    const project = await prisma.project.create({
      data: {
        userId: user.id,
        title: "Zero-Copy Route Test",
        status: "DRAFT",
      },
    });

    const externalDir = path.join(tempRoot, "route-media");
    await fsp.mkdir(externalDir, { recursive: true });
    const mp4Path = path.join(externalDir, "demo-local.mp4");
    const txtPath = path.join(externalDir, "not-a-video.txt");
    await fsp.writeFile(mp4Path, Buffer.alloc(4096, 0x41));
    await fsp.writeFile(txtPath, "hello");

    const badRel = await importLocalPost(
      new Request(`http://localhost/api/projects/${project.id}/import-local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: "../relative.mp4",
          ownershipConfirmed: true,
        }),
      }),
      { params: Promise.resolve({ id: project.id }) }
    );
    assert.equal(badRel.status, 400);

    const badExt = await importLocalPost(
      new Request(`http://localhost/api/projects/${project.id}/import-local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: txtPath,
          ownershipConfirmed: true,
        }),
      }),
      { params: Promise.resolve({ id: project.id }) }
    );
    assert.equal(badExt.status, 400);

    const noConfirm = await importLocalPost(
      new Request(`http://localhost/api/projects/${project.id}/import-local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: mp4Path,
          ownershipConfirmed: false,
        }),
      }),
      { params: Promise.resolve({ id: project.id }) }
    );
    assert.equal(noConfirm.status, 400);

    const okRes = await importLocalPost(
      new Request(`http://localhost/api/projects/${project.id}/import-local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: mp4Path,
          copyToLibrary: false,
          ownershipConfirmed: true,
        }),
      }),
      { params: Promise.resolve({ id: project.id }) }
    );
    assert.equal(okRes.status, 201);
    const json = (await okRes.json()) as {
      sourceVideo: { storageKey: string; fileSizeBytes: number };
      job: { type: string; status: string };
    };
    assert.equal(json.sourceVideo.fileSizeBytes, 4096);
    assert.equal(json.job.type, "EXTRACT_AND_TRANSCRIBE");
    assert.equal(json.job.status, "QUEUED");
  });
});
