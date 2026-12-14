import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { computeCropRect } from "@/lib/ffmpeg/crop";
import { LocalStorageAdapter } from "@/lib/storage/local-adapter";
import {
  sanitizeStorageKey,
  verifySignedStorageSignature,
} from "@/lib/storage/signing";

describe("9:16 crop geometry math", () => {
  it("computes even-dimension 9:16 center, left, right, and custom crops from 16:9 landscape", () => {
    const center = computeCropRect({
      srcWidth: 1920,
      srcHeight: 1080,
      cropMode: "CENTER",
    });
    assert.equal(center.cropH, 1080);
    assert.equal(center.cropW, 608);
    assert.equal(center.cropW % 2, 0);
    assert.equal(center.cropH % 2, 0);
    assert.equal(center.cropX, 656);

    const left = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "LEFT",
    });
    assert.equal(left.cropX, 0);
    assert.equal(left.cropW, 404);
    assert.equal(left.cropH, 720);

    const right = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "RIGHT",
    });
    assert.equal(right.cropX, 1280 - right.cropW);

    const custom = computeCropRect({
      srcWidth: 1280,
      srcHeight: 720,
      cropMode: "CUSTOM",
      customCrop: { x: 0.2, y: 0.1, width: 0.4, height: 0.8 },
    });
    assert.equal(custom.cropX, 256);
    assert.equal(custom.cropY, 72);
    assert.equal(custom.cropW % 2, 0);
    assert.equal(custom.cropH % 2, 0);
  });

  it("handles already-portrait input without stretching", () => {
    const tall = computeCropRect({
      srcWidth: 1080,
      srcHeight: 1920,
      cropMode: "AUTO",
    });
    assert.equal(tall.cropW, 1080);
    assert.equal(tall.cropH, 1920);
    assert.equal(tall.cropX, 0);
    assert.equal(tall.cropY, 0);
  });
});

describe("LocalStorageAdapter & HMAC signed URLs", () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `clipforge-storage-test-${Date.now()}`
  );
  const adapter = new LocalStorageAdapter(tempRoot);

  after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("rejects path traversal storage keys", async () => {
    assert.throws(() => sanitizeStorageKey("../etc/passwd"));
    await assert.rejects(() =>
      adapter.putObject("projects/../../secret.txt", "bad", "text/plain")
    );
  });

  it("writes, streams byte ranges, generates valid signed URLs, and deletes objects", async () => {
    const key = "projects/proj1/source/sample.mp4";
    const payload = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
    const info = await adapter.putObject(key, payload, "video/mp4");
    assert.equal(info.sizeBytes, payload.length);
    assert.ok(info.sha256);

    const range = await adapter.getObjectStream(key, { start: 10, end: 15 });
    const chunks: Buffer[] = [];
    for await (const c of range.stream) {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    assert.equal(Buffer.concat(chunks).toString("utf8"), "abcdef");
    assert.equal(range.contentRange, `bytes 10-15/${payload.length}`);

    const url = await adapter.getSignedDownloadUrl(key, {
      expiresInSeconds: 120,
      disposition: "attachment",
      downloadFilename: "clip.mp4",
    });
    const parsed = new URL(url, "http://localhost:3000");
    assert.equal(
      verifySignedStorageSignature({
        key,
        exp: parsed.searchParams.get("exp"),
        disp: parsed.searchParams.get("disp"),
        sig: parsed.searchParams.get("sig"),
      }),
      true
    );

    assert.equal(
      verifySignedStorageSignature({
        key,
        exp: parsed.searchParams.get("exp"),
        disp: parsed.searchParams.get("disp"),
        sig: parsed.searchParams.get("sig"),
        nowSec: Math.floor(Date.now() / 1000) + 500,
      }),
      false
    );

    await adapter.deleteObject(key);
    assert.equal(await adapter.headObject(key), null);
  });
});
