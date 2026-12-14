import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { serializeClipCandidate } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  LAYOUT_MODES,
  REFRAME_MODES,
  renderSettingsSchema,
} from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const batchFramingSchema = z.object({
  candidateIds: z.array(z.string().min(1)).min(1).max(30),
  aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS),
  customAspectWidth: z.number().int().min(360).max(1920).optional(),
  customAspectHeight: z.number().int().min(360).max(1920).optional(),
  layoutMode: z.enum(LAYOUT_MODES).optional(),
  cropZoom: z.number().min(1).max(3).optional(),
  cropPanX: z.number().min(-0.5).max(0.5).optional(),
  cropPanY: z.number().min(-0.5).max(0.5).optional(),
  reframeMode: z.enum(REFRAME_MODES).optional(),
  showCaptionBackground: z.boolean().nullable().optional(),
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
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = batchFramingSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid batch framing payload." },
      { status: 400 }
    );
  }

  const data = parsed.data;
  if (
    data.aspectRatio === "custom" &&
    ((data.customAspectWidth ?? 1080) % 2 !== 0 ||
      (data.customAspectHeight ?? 1920) % 2 !== 0)
  ) {
    return NextResponse.json(
      { error: "Custom aspect dimensions must be even integers between 360 and 1920." },
      { status: 400 }
    );
  }

  const rows = await prisma.clipCandidate.findMany({
    where: { projectId: project.id, id: { in: data.candidateIds } },
    include: { edit: true },
  });

  if (rows.length === 0) {
    return NextResponse.json(
      { error: "No matching clip candidates found in project." },
      { status: 404 }
    );
  }

  await prisma.$transaction(async (tx) => {
    for (const cand of rows) {
      const existingRender = renderSettingsSchema.safeParse(
        cand.edit?.renderSettingsJson ?? {}
      );
      const baseSettings = existingRender.success
        ? existingRender.data
        : { ...DEFAULT_RENDER_SETTINGS };

      const nextSettings = {
        ...baseSettings,
        ...(data.customAspectWidth !== undefined
          ? { customAspectWidth: data.customAspectWidth }
          : {}),
        ...(data.customAspectHeight !== undefined
          ? { customAspectHeight: data.customAspectHeight }
          : {}),
        ...(data.layoutMode !== undefined ? { layoutMode: data.layoutMode } : {}),
        ...(data.cropZoom !== undefined ? { cropZoom: data.cropZoom } : {}),
        ...(data.cropPanX !== undefined ? { cropPanX: data.cropPanX } : {}),
        ...(data.cropPanY !== undefined ? { cropPanY: data.cropPanY } : {}),
        ...(data.reframeMode !== undefined ? { reframeMode: data.reframeMode } : {}),
        ...(data.showCaptionBackground !== undefined
          ? { showCaptionBackground: data.showCaptionBackground }
          : {}),
      };

      await tx.clipEdit.upsert({
        where: { candidateId: cand.id },
        update: {
          aspectRatio: data.aspectRatio,
          renderSettingsJson: JSON.parse(
            JSON.stringify(nextSettings)
          ) as Prisma.InputJsonValue,
        },
        create: {
          candidateId: cand.id,
          startSec: cand.startSec,
          endSec: cand.endSec,
          titleText: cand.title,
          captionTheme: "CLEAN",
          cropMode: cand.suggestedCropMode,
          aspectRatio: data.aspectRatio,
          normalizeAudio: true,
          captionSegmentsJson: [],
          renderSettingsJson: JSON.parse(
            JSON.stringify(nextSettings)
          ) as Prisma.InputJsonValue,
        },
      });

      await tx.clipCandidate.update({
        where: { id: cand.id },
        data: { suggestedAspectRatio: data.aspectRatio },
      });
    }
  });

  const updated = await prisma.clipCandidate.findMany({
    where: { projectId: project.id, id: { in: rows.map((r) => r.id) } },
    include: {
      edit: true,
      renderOutputs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { status: true },
      },
    },
    orderBy: [{ rank: "asc" }, { startSec: "asc" }],
  });

  const storage = getStorageAdapter();
  const candidates = await Promise.all(
    updated.map(async (c) =>
      serializeClipCandidate(
        c,
        c.thumbnailKey
          ? await storage.getSignedDownloadUrl(c.thumbnailKey, {
              expiresInSeconds: 3600,
              disposition: "inline",
            })
          : null
      )
    )
  );

  return NextResponse.json({
    updatedCount: candidates.length,
    candidates,
  });
}
