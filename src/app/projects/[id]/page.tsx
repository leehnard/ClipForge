import { notFound, redirect } from "next/navigation";
import { inspectAllAgentProviders } from "@/lib/agents/provider";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { loadProjectDetailPayload } from "@/lib/project-queries";
import { getTranscriptRuntimeStatusAsync } from "@/lib/providers/transcript/status";
import { StudioWorkspaceClient } from "@/components/StudioWorkspaceClient";

export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  const [payload, agentRuntime, transcriptRuntime] = await Promise.all([
    loadProjectDetailPayload(id, user.id),
    inspectAllAgentProviders(),
    getTranscriptRuntimeStatusAsync(),
  ]);
  if (!payload) {
    notFound();
  }

  return (
    <StudioWorkspaceClient
      initialProject={payload.project}
      initialSourceVideo={payload.sourceVideo}
      initialJobs={payload.jobs}
      initialTranscript={payload.transcriptSegments}
      initialCandidates={payload.candidates}
      initialRenders={payload.renders}
      initialWorkflowRun={payload.latestWorkflowRun}
      initialAgentRuntime={agentRuntime}
      initialTranscriptRuntime={transcriptRuntime}
      maxUploadSizeMb={getEnv().MAX_UPLOAD_SIZE_MB}
    />
  );
}
