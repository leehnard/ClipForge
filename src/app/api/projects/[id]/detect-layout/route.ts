import fsp from "fs/promises";
import os from "os";
import path from "path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { detectStreamLayoutForClip } from "@/lib/ffmpeg/stream-layout-detector";
import { getStorageAdapter } from "@/lib/storage";
import { ALLOWED_ASPECT_RATIOS, type AspectRatio } from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const detectSchema = z.object({
  startSec: z.number().min(0).optional(),
  endSec: z.number().positive().optional(),
  aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).optional(),
  forceDetect: z.boolean().optional(),
});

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
    include: { sourceVideo: true },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (project.isDemoData || !project.sourceVideo) {
    return NextResponse.json(
      { error: "Source video file is required for visual layout analysis." },
      { status: 400 }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.trim()) {
      body = JSON.parse(raw) as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = detectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid layout detection request." },
      { status: 400 }
    );
  }

  const storage = getStorageAdapter();
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-layout-"));
  try {
    const ext = path.extname(project.sourceVideo.originalFilename) || ".mp4";
    const directPath = await storage.resolveReadableLocalPath?.(
      project.sourceVideo.storageKey
    );
    const localVideoPath =
      directPath ??
      (await storage.downloadToLocalFile(
        project.sourceVideo.storageKey,
        path.join(workDir, `source${ext}`)
      ));

    const aspectRatio: AspectRatio =
      parsed.data.aspectRatio ??
      ((ALLOWED_ASPECT_RATIOS as readonly string[]).includes(project.outputAspectRatio)
        ? (project.outputAspectRatio as AspectRatio)
        : "9:16");

    const detection = await detectStreamLayoutForClip({
      videoPath: localVideoPath,
      srcWidth: project.sourceVideo.width ?? 1280,
      srcHeight: project.sourceVideo.height ?? 720,
      totalDurationSec: project.sourceVideo.durationSec ?? 60,
      startSec: parsed.data.startSec,
      endSec: parsed.data.endSec,
      aspectRatio,
      forceDetect: parsed.data.forceDetect ?? false,
    });

    return NextResponse.json(detection);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to analyze video stream layout.";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
