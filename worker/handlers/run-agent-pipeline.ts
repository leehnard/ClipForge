import { AgentOrchestrator } from "@/lib/agents/orchestrator";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import {
  getWorkerHost,
  type JobExecutionContext,
  type RunAgentPipelineJobData,
} from "@/lib/queue/queues";

const log = createServiceLogger("worker-agent-pipeline");

export async function handleRunAgentPipeline(
  data: RunAgentPipelineJobData,
  ctx?: JobExecutionContext
): Promise<void> {
  const { processingJobId, projectId, workflowRunId, editingInstructionsOverride } =
    data;
  const startedAt = Date.now();
  const host = getWorkerHost();

  const dbJob = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
  });
  if (!dbJob) {
    throw new Error(`ProcessingJob ${processingJobId} not found.`);
  }
  if (dbJob.status === "SUCCEEDED" || dbJob.status === "CANCELLED") {
    return;
  }
  if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
    throw createAbortError("Agent pipeline aborted before start.");
  }

  const started = await prisma.processingJob.updateMany({
    where: { id: processingJobId, status: { not: "CANCELLED" } },
    data: {
      status: "PROCESSING",
      startedAt: dbJob.startedAt ?? new Date(),
      ...(ctx ? {} : { attempts: dbJob.attempts + 1 }),
      progress: 5,
      stageLabel: "Running AI studio agents",
      errorCode: null,
      errorMessage: null,
    },
  });
  if (
    started.count === 0 ||
    ctx?.signal.aborted ||
    host.isJobCancelled(processingJobId)
  ) {
    throw createAbortError("Agent pipeline aborted before start.");
  }

  try {
    const result = await AgentOrchestrator.runProjectPipeline({
      projectId,
      processingJobId,
      workflowRunId,
      editingInstructionsOverride,
      signal: ctx?.signal,
    });

    if (
      result.status === "CANCELLED" ||
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId)
    ) {
      await prisma.processingJob.updateMany({
        where: { id: processingJobId, status: { not: "CANCELLED" } },
        data: {
          status: "CANCELLED",
          stageLabel: "Cancelled",
          completedAt: new Date(),
          durationMs: Date.now() - startedAt,
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
      return;
    }

    const completed = await prisma.processingJob.updateMany({
      where: { id: processingJobId, status: { not: "CANCELLED" } },
      data: {
        status: "SUCCEEDED",
        progress: 100,
        stageLabel: "Ready for review",
        completedAt: new Date(),
        durationMs: Date.now() - startedAt,
        workerId: null,
        heartbeatAt: null,
        nextRunAt: null,
        result: {
          workflowRunId: result.workflowRunId,
          candidateCount: result.candidateCount,
          status: result.status,
        },
      },
    });
    if (completed.count === 0) {
      throw createAbortError("Agent pipeline job cancelled during completion.");
    }

    log.info({
      event: "agent_pipeline.succeeded",
      projectId,
      workflowRunId: result.workflowRunId,
      candidateCount: result.candidateCount,
    });
  } catch (err) {
    const latest = await prisma.processingJob.findUnique({
      where: { id: processingJobId },
      select: { status: true, attempts: true, maxAttempts: true },
    });

    if (
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId) ||
      isAbortError(err) ||
      latest?.status === "CANCELLED"
    ) {
      await AgentOrchestrator.cancelWorkflow(projectId, workflowRunId).catch(
        () => undefined
      );
      log.info({
        event: "agent_pipeline.cancelled",
        projectId,
        workflowRunId,
      });
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "Agent workflow execution failed.";
    const willRetry =
      Boolean(ctx) &&
      Boolean(latest && latest.attempts < latest.maxAttempts);

    if (!willRetry) {
      await prisma.processingJob.updateMany({
        where: { id: processingJobId, status: { not: "CANCELLED" } },
        data: {
          status: "FAILED",
          stageLabel: "Failed",
          errorCode: "AGENT_PIPELINE_FAILED",
          errorMessage: message.slice(0, 1000),
          completedAt: new Date(),
          durationMs: Date.now() - startedAt,
          workerId: null,
          heartbeatAt: null,
          nextRunAt: null,
        },
      });
    }

    log.error({
      event: "agent_pipeline.failed",
      projectId,
      workflowRunId,
      error: message,
      willRetry,
    });
    throw err;
  }
}
