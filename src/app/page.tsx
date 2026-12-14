import { redirect } from "next/navigation";
import { inspectAllAgentProviders } from "@/lib/agents/provider";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { loadDashboardPayload } from "@/lib/project-queries";
import { DashboardClient } from "@/components/DashboardClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const [dashboard, agentRuntime] = await Promise.all([
    loadDashboardPayload(user.id),
    inspectAllAgentProviders(),
  ]);

  return (
    <DashboardClient
      initialProjects={dashboard.projects}
      initialRecentTasks={dashboard.recentAgentTasks}
      initialRecentRenders={dashboard.recentRenders}
      agentRuntime={agentRuntime}
      maxUploadSizeMb={getEnv().MAX_UPLOAD_SIZE_MB}
    />
  );
}
