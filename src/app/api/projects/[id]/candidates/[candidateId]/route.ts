import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadClipEditorPayload } from "@/lib/project-queries";
import { serializeClipCandidate } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  clipEditPatchSchema,
  validateClipEditConstraints,
} from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const statusOnlySchema = z.object({
  candidateStatus: z.enum(["PROPOSED", "APPROVED", "REJECTED"]),
});

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const payload = await loadClipEditorPayload(id, candidateId, user.id);

  if (!payload) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  return NextResponse.json(payload);
}

export async function PATCH(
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

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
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
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const storage = getStorageAdapter();
  const signThumb = async (key: string | null | undefined) =>
    key
      ? storage.getSignedDownloadUrl(key, {
          expiresInSeconds: 3600,
          disposition: "inline",
        })
      : null;

  const bodyKeys = body && typeof body === "object" ? Object.keys(body) : [];
  if (bodyKeys.length === 1 && bodyKeys[0] === "candidateStatus") {
    const statusParsed = statusOnlySchema.safeParse(body);
    if (!statusParsed.success) {
      return NextResponse.json({ error: "Invalid candidate status." }, { status: 400 });
    }
    const nextStatus = statusParsed.data.candidateStatus;
    const updatedCandidate = await prisma.clipCandidate.update({
      where: { id: candidate.id },
      data: {
        status: nextStatus,
        ...(nextStatus === "APPROVED"
          ? { approvedAt: new Date(), approvedByUserId: user.id }
          : nextStatus === "PROPOSED" || nextStatus === "REJECTED"
            ? { approvedAt: null, approvedByUserId: null }
            : {}),
      },
      include: {
        edit: true,
        renderOutputs: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true },
        },
      },
    });
    return NextResponse.json({
      candidate: serializeClipCandidate(
        updatedCandidate,
        await signThumb(updatedCandidate.thumbnailKey)
      ),
    });
  }

  const parsed = clipEditPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid clip edit parameters." },
      { status: 400 }
    );
  }

  const validation = validateClipEditConstraints(
    parsed.data,
    project.sourceVideo?.durationSec
  );
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.errors[0], errors: validation.errors },
      { status: 400 }
    );
  }

  const data = parsed.data;

  const updated = await prisma.$transaction(async (tx) => {
    await tx.clipEdit.upsert({
      where: { candidateId: candidate.id },
      update: {
        startSec: data.startSec,
        endSec: data.endSec,
        titleText: data.titleText,
        captionTheme: data.captionTheme,
        cropMode: data.cropMode,
        aspectRatio: data.aspectRatio,
        customCropX: data.cropMode === "CUSTOM" ? (data.customCropX ?? 0) : null,
        customCropY: data.cropMode === "CUSTOM" ? (data.customCropY ?? 0) : null,
        customCropWidth:
          data.cropMode === "CUSTOM" ? (data.customCropWidth ?? 0.5625) : null,
        customCropHeight:
          data.cropMode === "CUSTOM" ? (data.customCropHeight ?? 1) : null,
        normalizeAudio: data.normalizeAudio,
        ...(data.captionSegments !== undefined
          ? { captionSegmentsJson: data.captionSegments }
          : {}),
        ...(data.renderSettings !== undefined
          ? {
              renderSettingsJson: JSON.parse(
                JSON.stringify(data.renderSettings)
              ) as Prisma.InputJsonValue,
            }
          : {}),
      },
      create: {
        candidateId: candidate.id,
        startSec: data.startSec,
        endSec: data.endSec,
        titleText: data.titleText,
        captionTheme: data.captionTheme,
        cropMode: data.cropMode,
        customCropX: data.cropMode === "CUSTOM" ? (data.customCropX ?? 0) : null,
        customCropY: data.cropMode === "CUSTOM" ? (data.customCropY ?? 0) : null,
        customCropWidth:
          data.cropMode === "CUSTOM" ? (data.customCropWidth ?? 0.5625) : null,
        customCropHeight:
          data.cropMode === "CUSTOM" ? (data.customCropHeight ?? 1) : null,
        aspectRatio: data.aspectRatio,
        normalizeAudio: data.normalizeAudio,
        captionSegmentsJson: data.captionSegments ?? [],
        renderSettingsJson: data.renderSettings
          ? (JSON.parse(JSON.stringify(data.renderSettings)) as Prisma.InputJsonValue)
          : undefined,
      },
    });

    await tx.clipCandidate.update({
      where: { id: candidate.id },
      data: {
        title: data.titleText,
        startSec: data.startSec,
        endSec: data.endSec,
        durationSec: Number((data.endSec - data.startSec).toFixed(2)),
        suggestedAspectRatio: data.aspectRatio,
        ...(data.candidateStatus
          ? {
              status: data.candidateStatus,
              ...(data.candidateStatus === "APPROVED"
                ? { approvedAt: new Date(), approvedByUserId: user.id }
                : {}),
            }
          : {}),
      },
    });

    return tx.clipCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
      include: {
        edit: true,
        renderOutputs: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true },
        },
      },
    });
  });

  return NextResponse.json({
    candidate: serializeClipCandidate(
      updated,
      await signThumb(updated.thumbnailKey)
    ),
    warnings: validation.warnings,
  });
}
