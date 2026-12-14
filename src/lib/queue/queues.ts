import type { ProcessingJob } from "@prisma/client";
import { AgentOrchestrator } from "@/lib/agents/orchestrator";
import { prisma } from "@/lib/db";
import { killProcessesForJob } from "@/lib/process-registry";
import {
  ANALYSIS_JOB_TYPES,
  type AnalyzeClipsJobData,
  type ExtractAndTranscribeJobData,
  type ImportMediaUrlJobData,
  type RenderClipJobData,
  type RunAgentPipelineJobData,
} from "./types";
import {
  ensureWorkerStarted,
  getWorkerHost,
  isWorkerAlive,
  type WorkerHost,
} from "./worker-host";

export * from "./types";
export { ensureWorkerStarted, getWorkerHost, isWorkerAlive };

async function wakeWorker(): Promise<void> {
  if (process.env.CLIPFORGE_DISABLE_WORKER === "1") {
    return;
  }
  await ensureWorkerStarted();
  getWorkerHost().wake();
}

export async function enqueueExtractAndTranscribe(
  data: ExtractAndTranscribeJobData
): Promise<string> {
  await prisma.processingJob.updateMany({
    where: {
      id: data.processingJobId,
      status: "QUEUED",
    },
    data: {
      nextRunAt: null,
    },
  });
  await wakeWorker();
  return data.processingJobId;
}

export async function enqueueAnalyzeClips(
  data: AnalyzeClipsJobData
): Promise<string> {
  await prisma.processingJob.updateMany({
    where: {
      id: data.processingJobId,
      status: "QUEUED",
    },
    data: {
      nextRunAt: null,
    },
  });
  await wakeWorker();
  return data.processingJobId;
}

export async function enqueueAgentPipeline(
  data: RunAgentPipelineJobData
): Promise<string> {
  const payload: Record<string, string> = {
    workflowRunId: data.workflowRunId,
  };
  if (data.editingInstructionsOverride !== undefined) {
    payload.editingInstructionsOverride = data.editingInstructionsOverride;
  }

  await prisma.processingJob.updateMany({
    where: {
      id: data.processingJobId,
      status: "QUEUED",
    },
    data: {
      nextRunAt: null,
      payload,
    },
  });
  await wakeWorker();
  return data.processingJobId;
}

export async function enqueueMediaUrlImport(
  data: ImportMediaUrlJobData
): Promise<string> {
  await prisma.processingJob.updateMany({
    where: {
      id: data.processingJobId,
      status: "QUEUED",
    },
    data: {
      nextRunAt: null,
      payload: { sourceUrl: data.sourceUrl },
    },
  });
  await wakeWorker();
  return data.processingJobId;
}

export async function enqueueRenderClip(
  data: RenderClipJobData
): Promise<string> {
  await prisma.processingJob.updateMany({
    where: {
      id: data.processingJobId,
      status: "QUEUED",
    },
    data: {
      nextRunAt: null,
      payload: {
        candidateId: data.candidateId,
        clipEditId: data.clipEditId,
        renderOutputId: data.renderOutputId,
      },
    },
  });
  await wakeWorker();
  return data.processingJobId;
}

export async function cancelProcessingJob(
  jobId: string
): Promise<ProcessingJob | null> {
  const existing = await prisma.processingJob.findUnique({
    where: { id: jobId },
    include: { renderOutput: true },
  });
  if (!existing) return null;

  const host = getWorkerHost();
  host.markJobCancelled(jobId);
  await host.abortJob(jobId);
  await killProcessesForJob(jobId);

  const updated = await prisma.$transaction(
    async (tx) => {
      await tx.processingJob.updateMany({
        where: {
          id: existing.id,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: {
          status: "CANCELLED",
          stageLabel: "Cancelled",
          completedAt: new Date(),
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
      const latestJob = await tx.processingJob.findUnique({
        where: { id: existing.id },
      });
      if (existing.renderOutput && latestJob?.status === "CANCELLED") {
        await tx.renderOutput.updateMany({
          where: {
            id: existing.renderOutput.id,
            status: { in: ["QUEUED", "PROCESSING"] },
          },
          data: { status: "CANCELLED" },
        });

        const activeRenders = await tx.renderOutput.count({
          where: {
            projectId: existing.projectId,
            status: { in: ["QUEUED", "PROCESSING"] },
          },
        });
        const succeededRenders = await tx.renderOutput.count({
          where: { projectId: existing.projectId, status: "SUCCEEDED" },
        });
        const candidateCount = await tx.clipCandidate.count({
          where: { projectId: existing.projectId },
        });
        if (activeRenders === 0) {
          await tx.project.update({
            where: { id: existing.projectId },
            data: {
              status:
                succeededRenders > 0
                  ? "COMPLETE"
                  : candidateCount > 0
                    ? "READY_FOR_REVIEW"
                    : "DRAFT",
            },
          });
        }
      }
      return latestJob;
    },
    { maxWait: 15_000, timeout: 25_000 }
  );

  // Abort again after DB commit so any job claimed in the pre-commit window is terminated immediately
  await host.abortJob(jobId);
  await killProcessesForJob(jobId);

  if (existing.type === "RUN_AGENT_PIPELINE" && updated?.status === "CANCELLED") {
    const payload = existing.payload as { workflowRunId?: string } | null;
    await AgentOrchestrator.cancelWorkflow(
      existing.projectId,
      payload?.workflowRunId
    );
    const candidateCount = await prisma.clipCandidate.count({
      where: { projectId: existing.projectId },
    });
    await prisma.project.update({
      where: { id: existing.projectId },
      data: {
        status: candidateCount > 0 ? "READY_FOR_REVIEW" : "DRAFT",
      },
    });
  }

  return updated;
}

export async function cancelProjectAnalysisJobs(
  projectId: string
): Promise<number> {
  const activeJobs = await prisma.processingJob.findMany({
    where: {
      projectId,
      type: { in: [...ANALYSIS_JOB_TYPES] },
      status: { in: ["QUEUED", "PROCESSING"] },
    },
  });

  const host = getWorkerHost();
  for (const job of activeJobs) {
    host.markJobCancelled(job.id);
  }
  await Promise.all(
    activeJobs.map(async (job) => {
      await host.abortJob(job.id);
      await killProcessesForJob(job.id);
    })
  );

  await Promise.all([
    AgentOrchestrator.cancelWorkflow(projectId),
    activeJobs.length > 0
      ? prisma.processingJob.updateMany({
          where: {
            id: { in: activeJobs.map((j) => j.id) },
            status: { in: ["QUEUED", "PROCESSING"] },
          },
          data: {
            status: "CANCELLED",
            stageLabel: "Cancelled",
            completedAt: new Date(),
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        })
      : Promise.resolve(),
  ]);

  // Abort again after DB commit so any job claimed in the pre-commit window is terminated immediately
  await Promise.all(
    activeJobs.map(async (job) => {
      await host.abortJob(job.id);
      await killProcessesForJob(job.id);
    })
  );

  const hasCandidates =
    (await prisma.clipCandidate.count({ where: { projectId } })) > 0;
  await prisma.project.update({
    where: { id: projectId },
    data: {
      status: hasCandidates ? "READY_FOR_REVIEW" : "DRAFT",
    },
  });

  return activeJobs.length;
}

export async function getQueueHealth(): Promise<{
  queue: "sqlite";
  workerAlive: boolean;
  stats: ReturnType<WorkerHost["getStats"]>;
}> {
  return {
    queue: "sqlite",
    workerAlive: isWorkerAlive(),
    stats: getWorkerHost().getStats(),
  };
}
