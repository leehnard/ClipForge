import { randomUUID } from "crypto";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { probeAudioFile } from "@/lib/ffmpeg/probe";
import { getStorageAdapter } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac"]);
const MAX_MUSIC_SIZE_BYTES = 25 * 1024 * 1024;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart form data containing an audio file." },
      { status: 400 }
    );
  }

  const rightsConfirmed = formData.get("rightsConfirmed");
  if (rightsConfirmed !== "true") {
    return NextResponse.json(
      { error: "Please confirm you own rights or permission to use this audio track." },
      { status: 400 }
    );
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Audio file is required." }, { status: 400 });
  }

  const ext = path.extname(file.name).toLowerCase() || ".mp3";
  if (!ALLOWED_AUDIO_EXTENSIONS.has(ext)) {
    return NextResponse.json(
      { error: "Unsupported audio format. Upload an .mp3, .wav, .m4a, or .aac file." },
      { status: 400 }
    );
  }

  if (file.size <= 0 || file.size > MAX_MUSIC_SIZE_BYTES) {
    return NextResponse.json(
      { error: "Audio file must be smaller than 25 MB." },
      { status: 400 }
    );
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-music-"));
  const safeBase = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, "_");
  const localPath = path.join(workDir, `track${ext}`);

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    await fsp.writeFile(localPath, buffer);
    let meta;
    try {
      meta = await probeAudioFile(localPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid audio file.";
      if (msg.includes("FFprobe binary not found") || msg.includes("Configured FFPROBE_PATH")) {
        throw err;
      }
      return NextResponse.json(
        { error: msg },
        { status: 400 }
      );
    }
    if (!meta.hasAudio || meta.durationSec <= 0.2) {
      return NextResponse.json(
        { error: "Uploaded file did not contain a readable audio stream." },
        { status: 400 }
      );
    }

    const storage = getStorageAdapter();
    const storageKey = `music/${project.id}/${randomUUID()}${ext}`;
    await storage.putFileFromPath(storageKey, localPath, file.type || "audio/mpeg");

    return NextResponse.json({
      storageKey,
      filename: safeBase,
      durationSec: Number(meta.durationSec.toFixed(2)),
    });
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
