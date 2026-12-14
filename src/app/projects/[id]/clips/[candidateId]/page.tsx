import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadClipEditorPayload } from "@/lib/project-queries";
import { getTranscriptRuntimeStatus } from "@/lib/providers/transcript/status";
import { ClipEditorClient } from "@/components/ClipEditorClient";

export const dynamic = "force-dynamic";

export default async function ClipEditorPage({
  params,
}: {
  params: Promise<{ id: string; candidateId: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id, candidateId } = await params;
  const payload = await loadClipEditorPayload(id, candidateId, user.id);
  if (!payload) {
    notFound();
  }

  return (
    <ClipEditorClient
      project={payload.project}
      sourceVideo={payload.sourceVideo}
      initialCandidate={payload.candidate}
      transcriptSegments={payload.transcriptSegments}
      initialRenders={payload.renders}
      initialTranscriptRuntime={getTranscriptRuntimeStatus()}
    />
  );
}
