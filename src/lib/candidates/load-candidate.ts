import { prisma } from "@/lib/db";
import { serializeClipCandidate, type SerializedClipCandidate } from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";

export async function loadSerializedCandidate(
  projectId: string,
  candidateId: string
): Promise<SerializedClipCandidate | null> {
  const row = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId },
    include: {
      edit: true,
      renderOutputs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { status: true },
      },
    },
  });
  if (!row) return null;

  const storage = getStorageAdapter();
  const thumbUrl = row.thumbnailKey
    ? await storage.getSignedDownloadUrl(row.thumbnailKey, {
        expiresInSeconds: 3600,
        disposition: "inline",
      })
    : null;

  return serializeClipCandidate(row, thumbUrl);
}
