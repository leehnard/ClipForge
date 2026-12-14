import dns from "dns/promises";
import net from "net";
import path from "path";
import { Readable } from "stream";
import type { ReadableStream as WebReadableStream } from "stream/web";
import { getStorageAdapter } from "@/lib/storage";
import type { StoredObjectInfo } from "@/lib/storage/types";
import { ALLOWED_VIDEO_EXTENSIONS, ALLOWED_VIDEO_MIME_TYPES } from "./upload";

const YOUTUBE_HOSTNAMES = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export interface YouTubeMetadataResult {
  isYouTube: true;
  videoId: string;
  canonicalUrl: string;
  title: string | null;
  authorName: string | null;
  thumbnailUrl: string | null;
  directDownloadSupported: false;
  guidance: string;
}

export interface RemoteMediaInspectionResult {
  isYouTube: false;
  valid: boolean;
  normalizedUrl: string | null;
  filename: string | null;
  contentType: string | null;
  contentLengthBytes: number | null;
  error?: string;
}

export type UrlInspectionResult =
  | YouTubeMetadataResult
  | RemoteMediaInspectionResult;

export function parseYouTubeUrl(
  rawUrl: string
): { videoId: string; canonicalUrl: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTNAMES.has(host)) {
    return null;
  }

  let videoId = "";
  if (host === "youtu.be" || host === "www.youtu.be") {
    videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
  } else if (parsed.pathname === "/watch") {
    videoId = parsed.searchParams.get("v") ?? "";
  } else {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (
      parts.length >= 2 &&
      (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live")
    ) {
      videoId = parts[1] ?? "";
    }
  }

  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    return null;
  }

  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export async function fetchYouTubeOEmbedMetadata(
  rawUrl: string
): Promise<YouTubeMetadataResult | null> {
  const yt = parseYouTubeUrl(rawUrl);
  if (!yt) return null;

  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(yt.canonicalUrl)}&format=json`;
  const guidance =
    "YouTube streams cannot be scraped directly by ClipForge. Your video title & thumbnail are linked as metadata — download your own MP4 from YouTube Studio (or attach an authorized direct MP4 URL) to analyze and render.";

  try {
    const res = await fetch(oembedUrl, {
      method: "GET",
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return {
        isYouTube: true,
        videoId: yt.videoId,
        canonicalUrl: yt.canonicalUrl,
        title: null,
        authorName: null,
        thumbnailUrl: `https://i.ytimg.com/vi/${yt.videoId}/hqdefault.jpg`,
        directDownloadSupported: false,
        guidance,
      };
    }

    const data = (await res.json()) as {
      title?: unknown;
      author_name?: unknown;
      thumbnail_url?: unknown;
    };

    return {
      isYouTube: true,
      videoId: yt.videoId,
      canonicalUrl: yt.canonicalUrl,
      title: typeof data.title === "string" ? data.title.slice(0, 120) : null,
      authorName:
        typeof data.author_name === "string"
          ? data.author_name.slice(0, 100)
          : null,
      thumbnailUrl:
        typeof data.thumbnail_url === "string" &&
        data.thumbnail_url.startsWith("https://")
          ? data.thumbnail_url
          : `https://i.ytimg.com/vi/${yt.videoId}/hqdefault.jpg`,
      directDownloadSupported: false,
      guidance,
    };
  } catch {
    return {
      isYouTube: true,
      videoId: yt.videoId,
      canonicalUrl: yt.canonicalUrl,
      title: null,
      authorName: null,
      thumbnailUrl: `https://i.ytimg.com/vi/${yt.videoId}/hqdefault.jpg`,
      directDownloadSupported: false,
      guidance,
    };
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((n) => Number(n));
  return (
    ((parts[0] << 24) >>> 0) +
    ((parts[1] << 16) >>> 0) +
    ((parts[2] << 8) >>> 0) +
    (parts[3] >>> 0)
  );
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(base);
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().split("%")[0];
  if (!ip) return true;

  const ipVersion = net.isIP(ip);
  if (ipVersion === 0) return true;

  if (ipVersion === 4) {
    const val = ipv4ToInt(ip);
    return (
      inCidr4(val, "0.0.0.0", 8) ||
      inCidr4(val, "10.0.0.0", 8) ||
      inCidr4(val, "100.64.0.0", 10) ||
      inCidr4(val, "127.0.0.0", 8) ||
      inCidr4(val, "169.254.0.0", 16) ||
      inCidr4(val, "172.16.0.0", 12) ||
      inCidr4(val, "192.0.0.0", 24) ||
      inCidr4(val, "192.0.2.0", 24) ||
      inCidr4(val, "192.168.0.0", 16) ||
      inCidr4(val, "198.18.0.0", 15) ||
      inCidr4(val, "198.51.100.0", 24) ||
      inCidr4(val, "203.0.113.0", 24) ||
      inCidr4(val, "224.0.0.0", 4) ||
      inCidr4(val, "240.0.0.0", 4)
    );
  }

  // IPv6 checks
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }
  // fc00::/7 Unique Local, fe80::/10 Link Local, ff00::/8 Multicast
  if (
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("fe8") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb") ||
    ip.startsWith("ff")
  ) {
    return true;
  }

  return false;
}

export async function validateRemoteMediaUrl(rawUrl: string): Promise<{
  valid: boolean;
  normalizedUrl: string | null;
  filename: string | null;
  extension: string | null;
  error?: string;
}> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Source media URL is required.",
    };
  }

  if (parseYouTubeUrl(trimmed)) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error:
        "YouTube URLs cannot be downloaded directly due to platform terms. Download your MP4 from YouTube Studio and upload it directly.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Invalid source URL format.",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Direct media import URLs must use https://.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Embedded credentials in source URLs are not permitted.",
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Local or internal hostnames are not permitted.",
    };
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Private or reserved IP addresses are not permitted.",
    };
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0) {
      return {
        valid: false,
        normalizedUrl: null,
        filename: null,
        extension: null,
        error: "Could not resolve source host DNS.",
      };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          valid: false,
          normalizedUrl: null,
          filename: null,
          extension: null,
          error: "Source URL resolves to a restricted private/internal IP address.",
        };
      }
    }
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: "Unable to resolve source media hostname.",
    };
  }

  const baseName = path.posix.basename(parsed.pathname) || "remote-video.mp4";
  const ext = path.posix.extname(baseName).toLowerCase();
  if (ext && !ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      normalizedUrl: null,
      filename: null,
      extension: null,
      error: `Unsupported remote file extension "${ext}". Only .mp4, .mov, .webm, and .mkv are supported.`,
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    filename: baseName,
    extension: ext || ".mp4",
  };
}

export async function inspectSourceUrl(rawUrl: string): Promise<UrlInspectionResult> {
  const yt = await fetchYouTubeOEmbedMetadata(rawUrl);
  if (yt) {
    return yt;
  }

  const check = await validateRemoteMediaUrl(rawUrl);
  if (!check.valid || !check.normalizedUrl) {
    return {
      isYouTube: false,
      valid: false,
      normalizedUrl: null,
      filename: null,
      contentType: null,
      contentLengthBytes: null,
      error: check.error ?? "Invalid media URL.",
    };
  }

  try {
    const res = await fetch(check.normalizedUrl, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const contentType =
      res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? null;
    const contentLengthRaw = res.headers.get("content-length");
    const contentLengthBytes =
      contentLengthRaw && Number.isFinite(Number(contentLengthRaw))
        ? Number(contentLengthRaw)
        : null;

    if (!res.ok) {
      return {
        isYouTube: false,
        valid: false,
        normalizedUrl: check.normalizedUrl,
        filename: check.filename,
        contentType,
        contentLengthBytes,
        error: `Remote server returned HTTP ${res.status}. Ensure the URL points directly to a downloadable MP4/MOV/WebM file.`,
      };
    }

    if (contentType && !ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
      return {
        isYouTube: false,
        valid: false,
        normalizedUrl: check.normalizedUrl,
        filename: check.filename,
        contentType,
        contentLengthBytes,
        error: `Remote URL responded with "${contentType}", not a supported video file.`,
      };
    }

    return {
      isYouTube: false,
      valid: true,
      normalizedUrl: check.normalizedUrl,
      filename: check.filename,
      contentType,
      contentLengthBytes,
    };
  } catch (err) {
    return {
      isYouTube: false,
      valid: false,
      normalizedUrl: check.normalizedUrl,
      filename: check.filename,
      contentType: null,
      contentLengthBytes: null,
      error:
        err instanceof Error
          ? `Unable to inspect remote URL: ${err.message}`
          : "Unable to inspect remote URL.",
    };
  }
}

import { createAbortError } from "@/lib/process-registry";

export async function downloadRemoteMediaToStorage(params: {
  url: string;
  storageKey: string;
  maxBytes: number;
  signal?: AbortSignal;
}): Promise<{
  stored: StoredObjectInfo;
  filename: string;
  mimeType: string;
}> {
  let currentUrl = params.url;
  let finalResponse: Response | null = null;
  let resolvedFilename = "remote-video.mp4";

  for (let hop = 0; hop < 4; hop++) {
    if (params.signal?.aborted) {
      throw createAbortError("Remote media download aborted.");
    }
    const validation = await validateRemoteMediaUrl(currentUrl);
    if (!validation.valid || !validation.normalizedUrl) {
      throw new Error(validation.error ?? "Invalid remote media URL.");
    }
    resolvedFilename = validation.filename ?? resolvedFilename;

    const timeoutSignal = AbortSignal.timeout(120_000);
    const requestSignal = params.signal
      ? AbortSignal.any([timeoutSignal, params.signal])
      : timeoutSignal;

    const res = await fetch(validation.normalizedUrl, {
      method: "GET",
      redirect: "manual",
      signal: requestSignal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error("Remote media URL returned an incomplete redirect.");
      }
      currentUrl = new URL(location, validation.normalizedUrl).toString();
      continue;
    }

    finalResponse = res;
    break;
  }

  if (!finalResponse) {
    throw new Error("Too many redirects while fetching remote media URL.");
  }

  if (!finalResponse.ok || !finalResponse.body) {
    throw new Error(
      `Failed to download remote media (HTTP ${finalResponse.status}).`
    );
  }

  const contentType =
    finalResponse.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase() || "video/mp4";

  if (!ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
    throw new Error(
      `Remote URL content-type "${contentType}" is not a supported video stream.`
    );
  }

  const contentLenHeader = finalResponse.headers.get("content-length");
  if (contentLenHeader) {
    const expected = Number(contentLenHeader);
    if (Number.isFinite(expected) && expected > params.maxBytes) {
      throw new Error(
        `Remote media exceeds maximum allowed size of ${Math.round(params.maxBytes / (1024 * 1024))} MB.`
      );
    }
  }

  const storage = getStorageAdapter();
  const nodeStream = Readable.fromWeb(
    finalResponse.body as unknown as WebReadableStream
  );
  const onAbortStream = () => {
    nodeStream.destroy(createAbortError("Remote media download aborted."));
  };
  if (params.signal) {
    if (params.signal.aborted) {
      onAbortStream();
    } else {
      params.signal.addEventListener("abort", onAbortStream, { once: true });
    }
  }

  let stored: StoredObjectInfo;
  try {
    stored = await storage.putFileFromStream(
      params.storageKey,
      nodeStream,
      contentType,
      params.maxBytes
    );
  } finally {
    params.signal?.removeEventListener("abort", onAbortStream);
  }

  if (stored.sizeBytes <= 0) {
    await storage.deleteObject(stored.key);
    throw new Error("Downloaded remote video file is empty.");
  }

  return {
    stored,
    filename: resolvedFilename,
    mimeType: contentType,
  };
}
