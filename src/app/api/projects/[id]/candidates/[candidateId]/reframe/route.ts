import fsp from "fs/promises";
import os from "os";
import path from "path";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { loadSerializedCandidate } from "@/lib/candidates/load-candidate";
import { prisma } from "@/lib/db";
import { detectStreamLayoutForClip } from "@/lib/ffmpeg/stream-layout-detector";
import { getStorageAdapter } from "@/lib/storage";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  REFRAME_MODES,
  renderSettingsSchema,
} from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reframeRequestSchema = z.object({
  reframeMode: z.enum(REFRAME_MODES).default("auto_track"),
  aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).optional(),
  customAspectWidth: z.number().int().min(360).max(1920).optional(),
  customAspectHeight: z.number().int().min(360).max(1920).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: { sourceVideo: true },
  });
  if (!project || !project.sourceVideo) {
    return NextResponse.json(
      { error: "Project source video not found." },
      { status: 404 }
    );
  }

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
    include: { edit: true },
  });
  if (!candidate) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = reframeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid reframe request." },
      { status: 400 }
    );
  }

  const existingRender = renderSettingsSchema.safeParse(
    candidate.edit?.renderSettingsJson ?? {}
  );
  const currentSettings = existingRender.success
    ? existingRender.data
    : { ...DEFAULT_RENDER_SETTINGS };

  const targetAspect =
    parsed.data.aspectRatio ??
    ((candidate.edit?.aspectRatio as typeof ALLOWED_ASPECT_RATIOS[number]) ||
      "9:16");
  const customW = parsed.data.customAspectWidth ?? currentSettings.customAspectWidth;
  const customH = parsed.data.customAspectHeight ?? currentSettings.customAspectHeight;

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-reframe-"));
  try {
    const storage = getStorageAdapter();
    const ext = path.extname(project.sourceVideo.originalFilename) || ".mp4";
    const localSource = path.join(workDir, `source${ext}`);
    await storage.downloadToLocalFile(project.sourceVideo.storageKey, localSource);

    const detection = await detectStreamLayoutForClip({
      videoPath: localSource,
      srcWidth: project.sourceVideo.width ?? 1280,
      srcHeight: project.sourceVideo.height ?? 720,
      totalDurationSec: project.sourceVideo.durationSec ?? candidate.endSec,
      startSec: candidate.edit?.startSec ?? candidate.startSec,
      endSec: candidate.edit?.endSec ?? candidate.endSec,
      aspectRatio: targetAspect,
      customDimensions: { width: customW, height: customH },
      reframeMode: parsed.data.reframeMode,
      forceDetect: true,
    });

    const nextLayoutMode =
      parsed.data.reframeMode === "character_priority"
        ? "subject_focus"
        : detection.isStreamingLayout && targetAspect !== "16:9"
          ? "stream_split"
          : currentSettings.layoutMode === "blur_backdrop"
            ? "blur_backdrop"
            : "subject_focus";

    const nextSettings = {
      ...currentSettings,
      reframeMode: parsed.data.reframeMode,
      customAspectWidth: customW,
      customAspectHeight: customH,
      layoutMode: nextLayoutMode,
      streamLayout: detection.suggestedStreamLayout ?? currentSettings.streamLayout,
      beatTimestampsSec:
        detection.suggestedBeatTimestampsSec.length > 0
          ? detection.suggestedBeatTimestampsSec
          : currentSettings.beatTimestampsSec,
      cropZoom: 1,
      cropPanX: 0,
      cropPanY: 0,
    };

    const nextCropMode =
      parsed.data.reframeMode === "center_subject" ? "CENTER" : "AUTO";

    await prisma.$transaction(async (tx) => {
      await tx.clipEdit.upsert({
        where: { candidateId: candidate.id },
        update: {
          aspectRatio: targetAspect,
          cropMode: nextCropMode,
          renderSettingsJson: JSON.parse(
            JSON.stringify(nextSettings)
          ) as Prisma.InputJsonValue,
        },
        create: {
          candidateId: candidate.id,
          startSec: candidate.startSec,
          endSec: candidate.endSec,
          titleText: candidate.title,
          captionTheme: "CLEAN",
          cropMode: nextCropMode,
          aspectRatio: targetAspect,
          normalizeAudio: true,
          captionSegmentsJson: [],
          renderSettingsJson: JSON.parse(
            JSON.stringify(nextSettings)
          ) as Prisma.InputJsonValue,
        },
      });
      await tx.clipCandidate.update({
        where: { id: candidate.id },
        data: {
          suggestedAspectRatio: targetAspect,
          suggestedCropMode: nextCropMode,
          ...(detection.suggestedStreamLayout
            ? {
                suggestedCropJson: JSON.parse(
                  JSON.stringify(detection.suggestedStreamLayout)
                ) as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
    });

    const updatedCandidate = await loadSerializedCandidate(project.id, candidate.id);
    return NextResponse.json({
      candidate: updatedCandidate,
      detection: {
        reframeMode: parsed.data.reframeMode,
        contentType: detection.contentType,
        isStreamingLayout: detection.isStreamingLayout,
        confidence: detection.confidence,
        reason: detection.reason,
        trackingMetrics: detection.trackingMetrics,
      },
    });
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
