import { NextResponse } from "next/server";
import type { Readable } from "stream";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";
import {
  sanitizeStorageKey,
  verifySignedStorageSignature,
} from "@/lib/storage/signing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function nodeStreamToWebStream(stream: Readable): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        const bytes =
          typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk);
        controller.enqueue(bytes);
      });
      stream.on("end", () => {
        controller.close();
      });
      stream.on("error", (err) => {
        controller.error(err);
      });
    },
    cancel() {
      stream.destroy();
    },
  });
}

function parseRangeHeader(
  rangeHeader: string | null,
  totalSize: number
): { start: number; end: number } | null {
  if (!rangeHeader || totalSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return null;
  const startRaw = match[1];
  const endRaw = match[2];

  if (!startRaw && !endRaw) return null;

  let start: number;
  let end: number;
  if (!startRaw) {
    const suffixLen = Number(endRaw);
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Math.min(Number(endRaw), totalSize - 1) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    return null;
  }
  return { start, end };
}

async function isAuthorizedForKey(key: string, reqUrl: URL): Promise<boolean> {
  const exp = reqUrl.searchParams.get("exp");
  const disp = reqUrl.searchParams.get("disp");
  const sig = reqUrl.searchParams.get("sig");

  if (verifySignedStorageSignature({ key, exp, disp, sig })) {
    return true;
  }

  const user = await getCurrentUser();
  if (!user) return false;

  const segments = key.split("/");
  if (
    (segments[0] === "projects" ||
      segments[0] === "renders" ||
      segments[0] === "music") &&
    segments[1]
  ) {
    const project = await prisma.project.findFirst({
      where: { id: segments[1], userId: user.id },
      select: { id: true },
    });
    return Boolean(project);
  }
  return false;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ key: string[] }> }
) {
  const { key: keySegments } = await context.params;
  let safeKey: string;
  try {
    safeKey = sanitizeStorageKey(keySegments.map(decodeURIComponent).join("/"));
  } catch {
    return NextResponse.json({ error: "Invalid file key." }, { status: 400 });
  }

  const url = new URL(req.url);
  const authorized = await isAuthorizedForKey(safeKey, url);
  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized file access." }, { status: 403 });
  }

  const storage = getStorageAdapter();
  const meta = await storage.headObject(safeKey);
  if (!meta) {
    return NextResponse.json({ error: "File not found." }, { status: 404 });
  }

  const rangeHeader = req.headers.get("range");
  const range = parseRangeHeader(rangeHeader, meta.sizeBytes);
  if (rangeHeader && !range) {
    return new NextResponse(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${meta.sizeBytes}`,
      },
    });
  }

  const result = await storage.getObjectStream(safeKey, range ?? undefined);
  const dispParam = url.searchParams.get("disp");
  const isAttachment =
    dispParam === "attachment" || url.searchParams.get("download") === "1";
  const requestedFilename = url.searchParams.get("filename");
  const fallbackName = safeKey.split("/").pop() || "clipforge-media";
  const safeFilename = (requestedFilename || fallbackName).replace(/["\r\n]/g, "");

  const headers = new Headers({
    "Content-Type": result.contentType,
    "Content-Length": String(result.contentLength),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=300",
    "Content-Disposition": `${isAttachment ? "attachment" : "inline"}; filename="${safeFilename}"`,
  });

  if (result.contentRange) {
    headers.set("Content-Range", result.contentRange);
  }

  return new NextResponse(nodeStreamToWebStream(result.stream), {
    status: range ? 206 : 200,
    headers,
  });
}
