import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { serializeRenderOutput } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";

export const runtime = "nodejs";

const renameRenderSchema = z.object({
  title: z.string().trim().min(1, "Render title is required.").max(140),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; renderId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, renderId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const existing = await prisma.renderOutput.findFirst({
    where: { id: renderId, projectId: project.id },
  });
  if (!existing) {
    return NextResponse.json({ error: "Render output not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = renameRenderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid render title." },
      { status: 400 }
    );
  }

  const updated = await prisma.renderOutput.update({
    where: { id: existing.id },
    data: { title: parsed.data.title },
    include: {
      processingJob: { select: { progress: true } },
      candidate: { select: { title: true } },
    },
  });

  const storage = getStorageAdapter();
  const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
    updated.status === "SUCCEEDED" && updated.storageKey
      ? storage.getSignedDownloadUrl(updated.storageKey, {
          expiresInSeconds: 3600,
          disposition: "inline",
        })
      : Promise.resolve(null),
    updated.status === "SUCCEEDED" && updated.storageKey
      ? storage.getSignedDownloadUrl(updated.storageKey, {
          expiresInSeconds: 3600,
          disposition: "attachment",
          downloadFilename: `${parsed.data.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "clipforge"}.mp4`,
        })
      : Promise.resolve(null),
    updated.thumbnailKey
      ? storage.getSignedDownloadUrl(updated.thumbnailKey, {
          expiresInSeconds: 3600,
          disposition: "inline",
        })
      : Promise.resolve(null),
  ]);

  return NextResponse.json({
    renderOutput: serializeRenderOutput(updated, {
      previewUrl,
      downloadUrl,
      thumbnailUrl,
    }),
  });
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string; renderId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, renderId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const render = await prisma.renderOutput.findFirst({
    where: { id: renderId, projectId: project.id },
  });
  if (!render) {
    return NextResponse.json({ error: "Render output not found." }, { status: 404 });
  }

  const keysToDelete = [
    render.storageKey,
    render.subtitleStorageKey,
    render.thumbnailKey,
  ].filter((k): k is string => Boolean(k));

  await prisma.renderOutput.delete({ where: { id: render.id } });
  const storage = getStorageAdapter();
  await Promise.all(keysToDelete.map((k) => storage.deleteObject(k)));

  return NextResponse.json({ ok: true });
}
