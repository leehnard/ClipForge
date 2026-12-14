import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isPrivateOrReservedIp,
  parseYouTubeUrl,
  validateRemoteMediaUrl,
} from "@/lib/validation/source-url";

describe("source URL & SSRF security validation", () => {
  it("parses valid YouTube URLs and rejects direct YouTube video downloading", async () => {
    const watch = parseYouTubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.deepEqual(watch, {
      videoId: "dQw4w9WgXcQ",
      canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });

    const short = parseYouTubeUrl("https://youtu.be/dQw4w9WgXcQ?t=12");
    assert.equal(short?.videoId, "dQw4w9WgXcQ");

    const shorts = parseYouTubeUrl("https://youtube.com/shorts/dQw4w9WgXcQ");
    assert.equal(shorts?.videoId, "dQw4w9WgXcQ");

    const dlCheck = await validateRemoteMediaUrl(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    assert.equal(dlCheck.valid, false);
    assert.ok(dlCheck.error?.includes("YouTube"));
  });

  it("blocks private, loopback, link-local, and metadata IP addresses against SSRF", async () => {
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("10.20.30.40"), true);
    assert.equal(isPrivateOrReservedIp("172.16.5.1"), true);
    assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("fe80::1"), true);
    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);

    const localHostRes = await validateRemoteMediaUrl("https://localhost/video.mp4");
    assert.equal(localHostRes.valid, false);

    const metadataRes = await validateRemoteMediaUrl(
      "https://169.254.169.254/latest/meta-data"
    );
    assert.equal(metadataRes.valid, false);

    const httpRes = await validateRemoteMediaUrl("http://example.com/video.mp4");
    assert.equal(httpRes.valid, false);
  });
});
