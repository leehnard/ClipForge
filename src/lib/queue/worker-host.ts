import { randomUUID } from "crypto";
import type { JobType, ProcessingJob, ProjectStatus } from "@prisma/client";
import { ensureDatabaseInitialized, prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import {
  createAbortError,
  isAbortError,
  killProcessesForJob,
  shutdownProcessRegistry,
} from "@/lib/process-registry";
import { handleAnalyzeClips } from "@worker/handlers/analyze-clips";
import { handleExtractAndTranscribe } from "@worker/handlers/extract-and-transcribe";
import { handleImportMediaUrl } from "@worker/handlers/import-media-url";
import { handleRenderClip } from "@worker/handlers/render-clip";
import { handleRunAgentPipeline } from "@worker/handlers/run-agent-pipeline";
import {
  ANALYSIS_BACKOFF_BASE_MS,
  ANALYSIS_JOB_TYPES,
  ANALYSIS_POOL_CONCURRENCY,
  RENDER_BACKOFF_BASE_MS,
  RENDER_JOB_TYPES,
  RENDER_POOL_CONCURRENCY,
  type JobExecutionContext,
} from "./types";

const log = createServiceLogger("clipforge-worker");

const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const WORKER_HEARTBEAT_TTL_MS = 35_000;

interface ActiveJobEntry {
  controller: AbortController;
  type: JobType;
  pool: "analysis" | "render";
  promise: Promise<void>;
}

export type JobHandlerOverride = (
  job: ProcessingJob,
  ctx: JobExecutionContext
) => Promise<void>;

export interface WorkerTestOverrides {
  analysisBackoffMs?: number;
  renderBackoffMs?: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
}

function projectStatusForJobType(type: JobType): ProjectStatus {
  switch (type) {
    case "IMPORT_MEDIA_URL":
      return "UPLOADING";
    case "EXTRACT_AND_TRANSCRIBE":
      return "TRANSCRIBING";
    case "RUN_AGENT_PIPELINE":
      return "PLANNING";
    case "ANALYZE_CLIPS":
      return "ANALYZING";
    case "RENDER_CLIP":
      return "RENDERING";
  }
}

async function withSqliteBusyRetry<T>(fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        attempt < 4 &&
        (msg.includes("SQLITE_BUSY") || msg.includes("database is locked"))
      ) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 25 * attempt));
        continue;
      }
      throw err;
    }
  }
}

export class WorkerHost {
  readonly workerId: string;
  private started = false;
  private stopped = false;
  private startingPromise: Promise<void> | null = null;
  private lastHeartbeatAt = 0;

  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private retryTimers = new Set<NodeJS.Timeout>();

  private readonly activeJobs = new Map<string, ActiveJobEntry>();
  private readonly cancelledJobIds = new Set<string>();
  private analysisPumping = false;
  private analysisRepump = false;
  private analysisPumpPromise: Promise<void> | null = null;
  private renderPumping = false;
  private renderRepump = false;
  private renderPumpPromise: Promise<void> | null = null;

  private testOverrides: WorkerTestOverrides = {};
  private handlerOverrides = new Map<JobType, JobHandlerOverride>();

  constructor(workerId?: string) {
    this.workerId =
      workerId ?? `clipforge-worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  }

  markJobCancelled(jobId: string): void {
    this.cancelledJobIds.add(jobId);
    if (this.cancelledJobIds.size > 2000) {
      const oldest = this.cancelledJobIds.values().next().value;
      if (oldest !== undefined) {
        this.cancelledJobIds.delete(oldest);
      }
    }
  }

  clearJobCancelled(jobId: string): void {
    this.cancelledJobIds.delete(jobId);
  }

  isJobCancelled(jobId: string): boolean {
    return this.cancelledJobIds.has(jobId);
  }

  setTestOverrides(overrides: WorkerTestOverrides): void {
    this.testOverrides = { ...overrides };
  }

  setHandlerOverrideForTests(
    type: JobType,
    handler: JobHandlerOverride | null
  ): void {
    if (handler) {
      this.handlerOverrides.set(type, handler);
    } else {
      this.handlerOverrides.delete(type);
    }
  }

  clearTestOverrides(): void {
    this.testOverrides = {};
    this.handlerOverrides.clear();
    this.cancelledJobIds.clear();
  }

  private get heartbeatIntervalMs(): number {
    return this.testOverrides.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  }

  private get pollIntervalMs(): number {
    return this.testOverrides.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  private get analysisBackoffBaseMs(): number {
    return this.testOverrides.analysisBackoffMs ?? ANALYSIS_BACKOFF_BASE_MS;
  }

  private get renderBackoffBaseMs(): number {
    return this.testOverrides.renderBackoffMs ?? RENDER_BACKOFF_BASE_MS;
  }

  async start(): Promise<void> {
    if (this.started && !this.stopped) return;
    if (this.startingPromise) return this.startingPromise;

    this.stopped = false;
    this.startingPromise = (async () => {
      await ensureDatabaseInitialized();
      await this.recoverStaleJobs();

      if (this.stopped) return;

      this.started = true;
      this.lastHeartbeatAt = Date.now();

      this.heartbeatTimer = setInterval(() => {
        void this.tickHeartbeat();
      }, this.heartbeatIntervalMs);
      if (typeof this.heartbeatTimer.unref === "function") {
        this.heartbeatTimer.unref();
      }

      this.pollTimer = setInterval(() => {
        this.wake();
      }, this.pollIntervalMs);
      if (typeof this.pollTimer.unref === "function") {
        this.pollTimer.unref();
      }

      log.info({
        event: "worker_host.ready",
        workerId: this.workerId,
        analysisConcurrency: ANALYSIS_POOL_CONCURRENCY,
        renderConcurrency: RENDER_POOL_CONCURRENCY,
      });

      this.wake();
    })().finally(() => {
      this.startingPromise = null;
    });

    return this.startingPromise;
  }

  private async tickHeartbeat(): Promise<void> {
    if (!this.started || this.stopped) return;
    this.lastHeartbeatAt = Date.now();

    const activeIds = Array.from(this.activeJobs.keys());
    if (activeIds.length === 0) return;

    try {
      await prisma.processingJob.updateMany({
        where: {
          id: { in: activeIds },
          status: "PROCESSING",
        },
        data: { heartbeatAt: new Date() },
      });
    } catch {
      // Best-effort DB heartbeat update
    }
  }

  async recoverStaleJobs(): Promise<number> {
    const activeIds = Array.from(this.activeJobs.keys());
    const staleJobs = await prisma.processingJob.findMany({
      where: {
        status: "PROCESSING",
        ...(activeIds.length > 0 ? { id: { notIn: activeIds } } : {}),
      },
      include: {
        renderOutput: true,
      },
    });

    if (staleJobs.length === 0) return 0;

    let recovered = 0;
    for (const job of staleJobs) {
      const payload = (job.payload as { workflowRunId?: string } | null) ?? null;

      if (job.attempts < job.maxAttempts) {
        await prisma.$transaction(async (tx) => {
          await tx.processingJob.update({
            where: { id: job.id },
            data: {
              status: "QUEUED",
              workerId: null,
              heartbeatAt: null,
              nextRunAt: null,
              stageLabel: "Recovered after interruption",
              errorCode: null,
              errorMessage: null,
            },
          });

          if (job.renderOutput) {
            await tx.renderOutput.update({
              where: { id: job.renderOutput.id },
              data: {
                status: "QUEUED",
                errorCode: null,
                errorMessage: null,
              },
            });
          }

          if (job.type === "RUN_AGENT_PIPELINE" && payload?.workflowRunId) {
            await tx.agentWorkflowRun.update({
              where: { id: payload.workflowRunId },
              data: {
                status: "QUEUED",
                currentStage: "Recovered after interruption",
                errorMessage: null,
              },
            });
            await tx.agentTask.updateMany({
              where: {
                workflowRunId: payload.workflowRunId,
                status: "WORKING",
              },
              data: {
                status: "QUEUED",
                latestActivity: "Recovered after interruption",
              },
            });
          }

          const project = await tx.project.findUnique({
            where: { id: job.projectId },
            select: { status: true },
          });
          if (
            project &&
            !(job.type === "RENDER_CLIP" && project.status === "COMPLETE")
          ) {
            await tx.project.update({
              where: { id: job.projectId },
              data: { status: projectStatusForJobType(job.type) },
            });
          }
        }, { maxWait: 15_000, timeout: 25_000 });
      } else {
        await prisma.$transaction(async (tx) => {
          await tx.processingJob.update({
            where: { id: job.id },
            data: {
              status: "FAILED",
              stageLabel: "Interrupted",
              errorCode: "WORKER_INTERRUPTED",
              errorMessage:
                "Job interrupted by application shutdown after max attempts.",
              completedAt: new Date(),
              workerId: null,
              heartbeatAt: null,
              nextRunAt: null,
            },
          });

          if (job.renderOutput) {
            await tx.renderOutput.update({
              where: { id: job.renderOutput.id },
              data: {
                status: "FAILED",
                errorCode: "WORKER_INTERRUPTED",
                errorMessage:
                  "Render interrupted by application shutdown after max attempts.",
              },
            });
          }

          if (job.type === "RUN_AGENT_PIPELINE" && payload?.workflowRunId) {
            await tx.agentWorkflowRun.update({
              where: { id: payload.workflowRunId },
              data: {
                status: "FAILED",
                currentStage: "Interrupted",
                errorMessage:
                  "Workflow interrupted by application shutdown after max attempts.",
                completedAt: new Date(),
              },
            });
            await tx.agentTask.updateMany({
              where: {
                workflowRunId: payload.workflowRunId,
                status: { in: ["QUEUED", "WORKING"] },
              },
              data: {
                status: "FAILED",
                errorCode: "WORKER_INTERRUPTED",
                errorMessage: "Interrupted by application shutdown.",
                completedAt: new Date(),
              },
            });
          }

          if (job.type === "RENDER_CLIP") {
            const [activeRenders, succeededRenders] = await Promise.all([
              tx.renderOutput.count({
                where: {
                  projectId: job.projectId,
                  status: { in: ["QUEUED", "PROCESSING"] },
                },
              }),
              tx.renderOutput.count({
                where: { projectId: job.projectId, status: "SUCCEEDED" },
              }),
            ]);
            if (activeRenders === 0) {
              await tx.project.update({
                where: { id: job.projectId },
                data: {
                  status:
                    succeededRenders > 0 ? "COMPLETE" : "READY_FOR_REVIEW",
                },
              });
            }
          } else {
            await tx.project.update({
              where: { id: job.projectId },
              data: { status: "FAILED" },
            });
          }
        }, { maxWait: 15_000, timeout: 25_000 });
      }
      recovered += 1;
    }

    log.warn({
      event: "worker_host.recovered_stale_jobs",
      workerId: this.workerId,
      recoveredCount: recovered,
    });

    return recovered;
  }

  wake(): void {
    if (!this.started || this.stopped) return;
    void this.pumpPool("analysis");
    void this.pumpPool("render");
  }

  private getPoolActiveCount(pool: "analysis" | "render"): number {
    let count = 0;
    for (const entry of this.activeJobs.values()) {
      if (entry.pool === pool) count += 1;
    }
    return count;
  }

  private pumpPool(pool: "analysis" | "render"): Promise<void> {
    if (!this.started || this.stopped) return Promise.resolve();

    if (pool === "analysis") {
      if (this.analysisPumping) {
        this.analysisRepump = true;
        return this.analysisPumpPromise ?? Promise.resolve();
      }
      this.analysisPumping = true;
      const promise = this.runPumpLoop("analysis").finally(() => {
        this.analysisPumping = false;
        this.analysisPumpPromise = null;
      });
      this.analysisPumpPromise = promise;
      return promise;
    }

    if (this.renderPumping) {
      this.renderRepump = true;
      return this.renderPumpPromise ?? Promise.resolve();
    }
    this.renderPumping = true;
    const promise = this.runPumpLoop("render").finally(() => {
      this.renderPumping = false;
      this.renderPumpPromise = null;
    });
    this.renderPumpPromise = promise;
    return promise;
  }

  private async runPumpLoop(pool: "analysis" | "render"): Promise<void> {
    const types = pool === "analysis" ? ANALYSIS_JOB_TYPES : RENDER_JOB_TYPES;
    const concurrency =
      pool === "analysis" ? ANALYSIS_POOL_CONCURRENCY : RENDER_POOL_CONCURRENCY;

    try {
      do {
        if (pool === "analysis") this.analysisRepump = false;
        else this.renderRepump = false;

        while (!this.stopped && this.getPoolActiveCount(pool) < concurrency) {
          const claimed = await this.claimNextJob(types);
          if (!claimed) {
            await this.scheduleNextRetryWakeup(types);
            break;
          }

          if (
            this.cancelledJobIds.has(claimed.id) ||
            claimed.status === "CANCELLED"
          ) {
            const cancelEntry: ActiveJobEntry = {
              controller: new AbortController(),
              type: claimed.type,
              pool,
              promise: this.ensureJobCancelledState(claimed.id, claimed),
            };
            cancelEntry.controller.abort();
            this.activeJobs.set(claimed.id, cancelEntry);
            try {
              await cancelEntry.promise;
            } finally {
              this.activeJobs.delete(claimed.id);
            }
            continue;
          }

          const controller = new AbortController();
          const entry: ActiveJobEntry = {
            controller,
            type: claimed.type,
            pool,
            promise: Promise.resolve(),
          };
          this.activeJobs.set(claimed.id, entry);
          entry.promise = this.executeClaimedJob(claimed, controller).catch(
            () => undefined
          );
        }
      } while (
        !this.stopped &&
        (pool === "analysis" ? this.analysisRepump : this.renderRepump)
      );
    } catch (err) {
      if (!this.stopped) {
        log.warn({
          event: "worker_host.pump_error",
          pool,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async claimNextJob(
    types: readonly JobType[]
  ): Promise<ProcessingJob | null> {
    const nowMs = Date.now();
    const placeholders = types.map(() => "?").join(", ");
    const sql = `
      UPDATE "ProcessingJob"
      SET "status" = 'PROCESSING',
          "workerId" = ?,
          "startedAt" = COALESCE("startedAt", ?),
          "heartbeatAt" = ?,
          "updatedAt" = ?,
          "nextRunAt" = NULL,
          "attempts" = "attempts" + 1
      WHERE "id" = (
        SELECT "id" FROM "ProcessingJob"
        WHERE "status" = 'QUEUED'
          AND "type" IN (${placeholders})
          AND ("nextRunAt" IS NULL OR "nextRunAt" <= ?)
        ORDER BY "createdAt" ASC
        LIMIT 1
      )
      AND "status" = 'QUEUED'
      RETURNING "id";
    `;

    const claimedIds = await withSqliteBusyRetry(() =>
      prisma.$queryRawUnsafe<Array<{ id: string }>>(
        sql,
        this.workerId,
        nowMs,
        nowMs,
        nowMs,
        ...types,
        nowMs
      )
    );

    if (!claimedIds || claimedIds.length === 0) {
      return null;
    }

    return prisma.processingJob.findUnique({
      where: { id: claimedIds[0].id },
    });
  }

  private async scheduleNextRetryWakeup(
    types: readonly JobType[]
  ): Promise<void> {
    if (this.stopped) return;
    try {
      const nextDelayed = await prisma.processingJob.findFirst({
        where: {
          status: "QUEUED",
          type: { in: [...types] },
          nextRunAt: { gt: new Date() },
        },
        orderBy: { nextRunAt: "asc" },
        select: { nextRunAt: true },
      });

      if (!nextDelayed?.nextRunAt) return;
      const delayMs = Math.max(
        20,
        Math.min(60_000, nextDelayed.nextRunAt.getTime() - Date.now() + 15)
      );

      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        this.wake();
      }, delayMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.retryTimers.add(timer);
    } catch {
      // Ignore scheduling errors during shutdown
    }
  }

  private async executeClaimedJob(
    job: ProcessingJob,
    controller: AbortController
  ): Promise<void> {
    const ctx: JobExecutionContext = {
      signal: controller.signal,
      updateProgress: async (progress: number, stageLabel?: string) => {
        if (controller.signal.aborted) return;
        const clamped = Math.max(0, Math.min(100, Math.round(progress)));
        await prisma.processingJob
          .updateMany({
            where: {
              id: job.id,
              status: "PROCESSING",
            },
            data: {
              progress: clamped,
              ...(stageLabel !== undefined ? { stageLabel } : {}),
              heartbeatAt: new Date(),
            },
          })
          .catch(() => undefined);
      },
    };

    try {
      if (controller.signal.aborted || this.cancelledJobIds.has(job.id)) {
        throw createAbortError("Job cancelled before execution.");
      }

      const override = this.handlerOverrides.get(job.type);
      if (override) {
        await override(job, ctx);
        return;
      }

      const payload = (job.payload as Record<string, unknown> | null) ?? {};

      if (job.type === "IMPORT_MEDIA_URL") {
        const sourceUrl =
          typeof payload.sourceUrl === "string" ? payload.sourceUrl : "";
        if (!sourceUrl) {
          throw new Error(`Missing sourceUrl payload for job ${job.id}.`);
        }
        await handleImportMediaUrl(
          {
            processingJobId: job.id,
            projectId: job.projectId,
            sourceUrl,
          },
          ctx
        );
      } else if (job.type === "EXTRACT_AND_TRANSCRIBE") {
        await handleExtractAndTranscribe(
          {
            processingJobId: job.id,
            projectId: job.projectId,
          },
          ctx
        );
      } else if (job.type === "ANALYZE_CLIPS") {
        await handleAnalyzeClips(
          {
            processingJobId: job.id,
            projectId: job.projectId,
          },
          ctx
        );
      } else if (job.type === "RUN_AGENT_PIPELINE") {
        const workflowRunId =
          typeof payload.workflowRunId === "string" ? payload.workflowRunId : "";
        const editingInstructionsOverride =
          typeof payload.editingInstructionsOverride === "string"
            ? payload.editingInstructionsOverride
            : undefined;
        if (!workflowRunId) {
          throw new Error(`Missing workflowRunId payload for job ${job.id}.`);
        }
        await handleRunAgentPipeline(
          {
            processingJobId: job.id,
            projectId: job.projectId,
            workflowRunId,
            editingInstructionsOverride,
          },
          ctx
        );
      } else if (job.type === "RENDER_CLIP") {
        const candidateId =
          job.clipCandidateId ??
          (typeof payload.candidateId === "string" ? payload.candidateId : "");
        let renderOutputId =
          job.renderOutputId ??
          (typeof payload.renderOutputId === "string"
            ? payload.renderOutputId
            : "");
        let clipEditId =
          typeof payload.clipEditId === "string" ? payload.clipEditId : "";

        if (!renderOutputId || !clipEditId) {
          const renderRow = await prisma.renderOutput.findUnique({
            where: { processingJobId: job.id },
            select: { id: true, clipEditId: true },
          });
          if (renderRow) {
            renderOutputId = renderOutputId || renderRow.id;
            clipEditId = clipEditId || renderRow.clipEditId;
          }
        }

        if (!candidateId || !clipEditId || !renderOutputId) {
          throw new Error(`Missing render metadata for job ${job.id}.`);
        }

        await handleRenderClip(
          {
            processingJobId: job.id,
            projectId: job.projectId,
            candidateId,
            clipEditId,
            renderOutputId,
          },
          ctx
        );
      } else {
        throw new Error(`Unsupported job type: ${String(job.type)}`);
      }
    } catch (err) {
      const latest = await prisma.processingJob
        .findUnique({
          where: { id: job.id },
          include: { renderOutput: true },
        })
        .catch(() => null);

      const cancelled =
        controller.signal.aborted ||
        this.cancelledJobIds.has(job.id) ||
        isAbortError(err) ||
        latest?.status === "CANCELLED";

      if (cancelled) {
        await this.ensureJobCancelledState(job.id, latest);
        log.info({
          event: "worker_host.job_cancelled",
          jobId: job.id,
          type: job.type,
        });
        return;
      }

      const errorMessage = err instanceof Error ? err.message : String(err);

      if (latest && latest.attempts < latest.maxAttempts && !this.stopped) {
        const baseMs =
          job.type === "RENDER_CLIP"
            ? this.renderBackoffBaseMs
            : this.analysisBackoffBaseMs;
        const backoffMs = Math.min(
          60_000,
          baseMs * Math.pow(2, Math.max(0, latest.attempts - 1))
        );
        const nextRunAt = new Date(Date.now() + backoffMs);
        const payload =
          (latest.payload as { workflowRunId?: string } | null) ?? null;

        let scheduledRetry = false;
        await prisma.$transaction(async (tx) => {
          const updatedRetry = await tx.processingJob.updateMany({
            where: { id: job.id, status: { not: "CANCELLED" } },
            data: {
              status: "QUEUED",
              workerId: null,
              heartbeatAt: null,
              nextRunAt,
              completedAt: null,
              stageLabel: `Retrying (${latest.attempts}/${latest.maxAttempts})`,
              errorMessage: errorMessage.slice(0, 1000),
            },
          });
          if (updatedRetry.count === 0) {
            return;
          }
          scheduledRetry = true;

          if (latest.renderOutput) {
            await tx.renderOutput.updateMany({
              where: { id: latest.renderOutput.id, status: { not: "CANCELLED" } },
              data: {
                status: "QUEUED",
                errorCode: null,
                errorMessage: null,
              },
            });
          }

          if (latest.type === "RUN_AGENT_PIPELINE" && payload?.workflowRunId) {
            await tx.agentWorkflowRun.updateMany({
              where: { id: payload.workflowRunId, status: { not: "CANCELLED" } },
              data: {
                status: "QUEUED",
                currentStage: `Retrying (${latest.attempts}/${latest.maxAttempts})`,
                errorMessage: null,
              },
            });
          }

          const proj = await tx.project.findUnique({
            where: { id: latest.projectId },
            select: { status: true },
          });
          if (
            proj &&
            !(latest.type === "RENDER_CLIP" && proj.status === "COMPLETE")
          ) {
            await tx.project.update({
              where: { id: latest.projectId },
              data: { status: projectStatusForJobType(latest.type) },
            });
          }
        }, { maxWait: 15_000, timeout: 25_000 });

        if (!scheduledRetry) {
          await this.ensureJobCancelledState(job.id);
          return;
        }

        const retryTimer = setTimeout(() => {
          this.retryTimers.delete(retryTimer);
          this.wake();
        }, backoffMs + 10);
        if (typeof retryTimer.unref === "function") {
          retryTimer.unref();
        }
        this.retryTimers.add(retryTimer);

        log.warn({
          event: "worker_host.job_retry_scheduled",
          jobId: job.id,
          type: job.type,
          attempt: latest.attempts,
          maxAttempts: latest.maxAttempts,
          backoffMs,
          error: errorMessage,
        });
      } else if (
        latest &&
        latest.status !== "FAILED" &&
        latest.status !== "CANCELLED"
      ) {
        const failedRes = await prisma.processingJob
          .updateMany({
            where: { id: job.id, status: { not: "CANCELLED" } },
            data: {
              status: "FAILED",
              stageLabel: "Failed",
              errorCode: "WORKER_EXECUTION_FAILED",
              errorMessage: errorMessage.slice(0, 1000),
              completedAt: new Date(),
              workerId: null,
              heartbeatAt: null,
              nextRunAt: null,
            },
          })
          .catch(() => ({ count: 0 }));

        if (failedRes.count > 0 && latest.renderOutput) {
          await prisma.renderOutput
            .updateMany({
              where: { id: latest.renderOutput.id, status: { not: "CANCELLED" } },
              data: {
                status: "FAILED",
                errorCode: "WORKER_EXECUTION_FAILED",
                errorMessage: errorMessage.slice(0, 1000),
              },
            })
            .catch(() => undefined);
        }
      }
    } finally {
      this.activeJobs.delete(job.id);
      if (!this.stopped) {
        this.wake();
      }
    }
  }

  private async ensureJobCancelledState(
    jobId: string,
    latest?: ProcessingJob | null
  ): Promise<void> {
    if (!this.cancelledJobIds.has(jobId) && latest?.status !== "CANCELLED") {
      return;
    }
    const job =
      latest ??
      (await prisma.processingJob
        .findUnique({
          where: { id: jobId },
        })
        .catch(() => null));
    if (!job) return;
    if (!this.cancelledJobIds.has(jobId) && job.status !== "CANCELLED") {
      return;
    }

    const payload = (job.payload as { workflowRunId?: string } | null) ?? null;

    await withSqliteBusyRetry(() =>
      prisma.$transaction(
        async (tx) => {
          await tx.processingJob.updateMany({
            where: {
              id: job.id,
              status: { in: ["QUEUED", "PROCESSING"] },
            },
            data: {
              status: "CANCELLED",
              stageLabel: "Cancelled",
              completedAt: job.completedAt ?? new Date(),
              workerId: null,
              heartbeatAt: null,
              nextRunAt: null,
            },
          });

          if (job.type === "RENDER_CLIP") {
            await tx.renderOutput.updateMany({
              where: {
                processingJobId: job.id,
                status: { in: ["QUEUED", "PROCESSING"] },
              },
              data: { status: "CANCELLED" },
            });

            const activeRenders = await tx.renderOutput.count({
              where: {
                projectId: job.projectId,
                status: { in: ["QUEUED", "PROCESSING"] },
              },
            });
            const succeededRenders = await tx.renderOutput.count({
              where: { projectId: job.projectId, status: "SUCCEEDED" },
            });
            const candidateCount = await tx.clipCandidate.count({
              where: { projectId: job.projectId },
            });
            const proj = await tx.project.findUnique({
              where: { id: job.projectId },
              select: { status: true },
            });

            if (activeRenders === 0 && proj?.status === "RENDERING") {
              await tx.project.update({
                where: { id: job.projectId },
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
          } else {
            if (job.type === "RUN_AGENT_PIPELINE") {
              const targetRuns = await tx.agentWorkflowRun.findMany({
                where: {
                  projectId: job.projectId,
                  ...(payload?.workflowRunId
                    ? { id: payload.workflowRunId }
                    : {}),
                  status: { in: ["QUEUED", "RUNNING"] },
                },
                select: { id: true },
              });
              const runIds = targetRuns.map((r) => r.id);
              if (runIds.length > 0) {
                await tx.agentWorkflowRun.updateMany({
                  where: { id: { in: runIds } },
                  data: {
                    status: "CANCELLED",
                    currentStage: "Cancelled by creator",
                    completedAt: new Date(),
                  },
                });
                await tx.agentTask.updateMany({
                  where: {
                    workflowRunId: { in: runIds },
                    status: { in: ["IDLE", "QUEUED", "WORKING"] },
                  },
                  data: {
                    status: "CANCELLED",
                    latestActivity: "Cancelled by user",
                    completedAt: new Date(),
                  },
                });
              }
            }

            const activeAnalysisJobs = await tx.processingJob.count({
              where: {
                projectId: job.projectId,
                type: { in: [...ANALYSIS_JOB_TYPES] },
                status: { in: ["QUEUED", "PROCESSING"] },
              },
            });
            const succeededRenders = await tx.renderOutput.count({
              where: { projectId: job.projectId, status: "SUCCEEDED" },
            });
            const candidateCount = await tx.clipCandidate.count({
              where: { projectId: job.projectId },
            });
            const proj = await tx.project.findUnique({
              where: { id: job.projectId },
              select: { status: true },
            });

            if (
              activeAnalysisJobs === 0 &&
              proj &&
              (proj.status === "UPLOADING" ||
                proj.status === "TRANSCRIBING" ||
                proj.status === "PLANNING" ||
                proj.status === "ANALYZING")
            ) {
              await tx.project.update({
                where: { id: job.projectId },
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
        },
        { maxWait: 15_000, timeout: 25_000 }
      )
    ).catch((err) => {
      log.warn({
        event: "worker_host.ensure_cancelled_failed",
        jobId: job.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  async abortJob(jobId: string): Promise<boolean> {
    this.markJobCancelled(jobId);
    const active = this.activeJobs.get(jobId);
    let aborted = false;
    if (active) {
      aborted = true;
      active.controller.abort();
    }
    const killed = await killProcessesForJob(jobId);
    if (active) {
      await Promise.race([
        active.promise,
        new Promise<void>((r) => setTimeout(r, 3000)),
      ]);
    }
    return aborted || killed > 0;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();

    const activeEntries = Array.from(this.activeJobs.values());
    for (const entry of activeEntries) {
      entry.controller.abort();
    }

    await shutdownProcessRegistry();

    if (activeEntries.length > 0) {
      await Promise.race([
        Promise.allSettled(activeEntries.map((e) => e.promise)),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    const pumpPromises = [
      this.analysisPumpPromise,
      this.renderPumpPromise,
    ].filter((p): p is Promise<void> => Boolean(p));
    if (pumpPromises.length > 0) {
      await Promise.race([
        Promise.allSettled(pumpPromises),
        new Promise<void>((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    this.activeJobs.clear();
    this.cancelledJobIds.clear();
  }

  isAlive(): boolean {
    return (
      this.started &&
      !this.stopped &&
      Date.now() - this.lastHeartbeatAt < WORKER_HEARTBEAT_TTL_MS
    );
  }

  getStats() {
    return {
      workerId: this.workerId,
      alive: this.isAlive(),
      started: this.started,
      stopped: this.stopped,
      lastHeartbeatAt: this.lastHeartbeatAt,
      activeCount: this.activeJobs.size,
      activeAnalysisCount: this.getPoolActiveCount("analysis"),
      activeRenderCount: this.getPoolActiveCount("render"),
      activeJobIds: Array.from(this.activeJobs.keys()),
    };
  }
}

const globalForWorkerHost = globalThis as unknown as {
  __clipforgeWorkerHost?: WorkerHost;
};

export function getWorkerHost(): WorkerHost {
  if (!globalForWorkerHost.__clipforgeWorkerHost) {
    globalForWorkerHost.__clipforgeWorkerHost = new WorkerHost();
  }
  return globalForWorkerHost.__clipforgeWorkerHost;
}

export async function ensureWorkerStarted(): Promise<WorkerHost> {
  const host = getWorkerHost();
  if (!host.isAlive()) {
    await host.start();
  }
  return host;
}

export function isWorkerAlive(): boolean {
  return getWorkerHost().isAlive();
}

export async function resetWorkerHostForTests(): Promise<void> {
  if (globalForWorkerHost.__clipforgeWorkerHost) {
    await globalForWorkerHost.__clipforgeWorkerHost.stop();
    globalForWorkerHost.__clipforgeWorkerHost.clearTestOverrides();
    globalForWorkerHost.__clipforgeWorkerHost = undefined;
  }
}
