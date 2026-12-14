import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { loadProjectDetailPayload } from "@/lib/project-queries";
import { serializeProjectSummary } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  updateProjectSchema,
  validateReferenceUrl,
} from "@/lib/validation/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createServiceLogger("api-project-detail");

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const payload = await loadProjectDetailPayload(id, user.id);

  if (!payload) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  return NextResponse.json(payload);
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const existing = await prisma.project.findFirst({
    where: { id, userId: user.id },
  });
  if (!existing) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = updateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid project update." },
      { status: 400 }
    );
  }

  let normalizedRef: string | null | undefined;
  if (parsed.data.referenceUrl !== undefined) {
    const refCheck = validateReferenceUrl(parsed.data.referenceUrl);
    if (!refCheck.valid) {
      return NextResponse.json({ error: refCheck.error }, { status: 400 });
    }
    normalizedRef = refCheck.normalized;
  }

  const updated = await prisma.project.update({
    where: { id: existing.id },
    data: {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined
        ? { description: parsed.data.description?.trim() || null }
        : {}),
      ...(normalizedRef !== undefined ? { referenceUrl: normalizedRef } : {}),
      ...(parsed.data.editingInstructions !== undefined
        ? { editingInstructions: parsed.data.editingInstructions?.trim() || null }
        : {}),
      ...(parsed.data.targetPlatform !== undefined
        ? { targetPlatform: parsed.data.targetPlatform }
        : {}),
      ...(parsed.data.outputAspectRatio !== undefined
        ? { outputAspectRatio: parsed.data.outputAspectRatio }
        : {}),
      ...(parsed.data.editingStyle !== undefined
        ? { editingStyle: parsed.data.editingStyle }
        : {}),
      ...(parsed.data.defaultCaptionTheme !== undefined
        ? { defaultCaptionTheme: parsed.data.defaultCaptionTheme }
        : {}),
      ...(parsed.data.desiredClipCount !== undefined
        ? { desiredClipCount: parsed.data.desiredClipCount }
        : {}),
      ...(parsed.data.transcriptionLanguage !== undefined
        ? { transcriptionLanguage: parsed.data.transcriptionLanguage }
        : {}),
    },
    include: {
      sourceVideo: true,
      jobs: { orderBy: { createdAt: "desc" }, take: 3 },
      renderOutputs: { select: { status: true } },
      _count: { select: { clipCandidates: true, renderOutputs: true } },
    },
  });

  return NextResponse.json({ project: serializeProjectSummary(updated) });
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: {
      sourceVideo: true,
      clipCandidates: { select: { thumbnailKey: true } },
      renderOutputs: true,
    },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const storage = getStorageAdapter();
  const keysToDelete: string[] = [];
  if (project.thumbnailKey) keysToDelete.push(project.thumbnailKey);
  if (project.sourceVideo) {
    keysToDelete.push(project.sourceVideo.storageKey);
    if (project.sourceVideo.extractedAudioKey) {
      keysToDelete.push(project.sourceVideo.extractedAudioKey);
    }
    if (project.sourceVideo.sidecarSubtitleKey) {
      keysToDelete.push(project.sourceVideo.sidecarSubtitleKey);
    }
    if (project.sourceVideo.thumbnailKey) {
      keysToDelete.push(project.sourceVideo.thumbnailKey);
    }
  }
  for (const cand of project.clipCandidates) {
    if (cand.thumbnailKey) keysToDelete.push(cand.thumbnailKey);
  }
  for (const render of project.renderOutputs) {
    if (render.storageKey) keysToDelete.push(render.storageKey);
    if (render.subtitleStorageKey) keysToDelete.push(render.subtitleStorageKey);
    if (render.thumbnailKey) keysToDelete.push(render.thumbnailKey);
  }

  await prisma.project.delete({ where: { id: project.id } });
  await Promise.all(
    Array.from(new Set(keysToDelete)).map((key) => storage.deleteObject(key))
  );

  log.info({
    event: "project.deleted",
    projectId: project.id,
    userId: user.id,
    deletedObjectCount: keysToDelete.length,
  });

  return NextResponse.json({ ok: true });
}
