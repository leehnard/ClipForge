import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { serializeProjectSummary, serializeRenderOutput } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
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
      _count: { select: { clipCandidates: true, renderOutputs: true } },
      renderOutputs: {
        orderBy: { createdAt: "desc" },
        include: {
          processingJob: { select: { progress: true } },
          candidate: { select: { title: true } },
        },
      },
    },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const storage = getStorageAdapter();
  const renders = await Promise.all(
    project.renderOutputs.map(async (render) => {
      const thumbnailUrl = render.thumbnailKey
        ? await storage.getSignedDownloadUrl(render.thumbnailKey, {
            expiresInSeconds: 3600,
            disposition: "inline",
          })
        : null;

      if (render.status === "SUCCEEDED" && render.storageKey) {
        const [previewUrl, downloadUrl] = await Promise.all([
          storage.getSignedDownloadUrl(render.storageKey, {
            expiresInSeconds: 3600,
            disposition: "inline",
          }),
          storage.getSignedDownloadUrl(render.storageKey, {
            expiresInSeconds: 3600,
            disposition: "attachment",
            downloadFilename: `clipforge-${render.candidateId.slice(-6)}.mp4`,
          }),
        ]);
        return serializeRenderOutput(render, {
          previewUrl,
          downloadUrl,
          thumbnailUrl,
        });
      }
      return serializeRenderOutput(render, {
        previewUrl: null,
        downloadUrl: null,
        thumbnailUrl,
      });
    })
  );

  return NextResponse.json({
    project: serializeProjectSummary(project),
    renders,
  });
}
