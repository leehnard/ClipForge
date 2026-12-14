import { NextResponse } from "next/server";
import { inspectAllAgentProviders } from "@/lib/agents/provider";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  getProjectStatusLabel,
  serializeAgentWorkflowRun,
  serializeProcessingJob,
} from "@/lib/serializers";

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
    select: { id: true, status: true },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const [latestRun, jobs, agentRuntime] = await Promise.all([
    prisma.agentWorkflowRun.findFirst({
      where: { projectId: project.id },
      orderBy: { createdAt: "desc" },
      include: {
        tasks: {
          orderBy: { createdAt: "asc" },
        },
      },
    }),
    prisma.processingJob.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
    inspectAllAgentProviders(),
  ]);

  const serializedRun = latestRun ? serializeAgentWorkflowRun(latestRun) : null;

  return NextResponse.json({
    projectStatus: project.status,
    uiStatusLabel: getProjectStatusLabel(project.status),
    latestWorkflowRun: serializedRun,
    tasks: serializedRun?.tasks ?? [],
    jobs: jobs.map(serializeProcessingJob),
    agentRuntime,
  });
}
