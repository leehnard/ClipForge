import { analyzeTranscriptForClips } from "@/lib/analysis/clip-analyzer";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { getClipAnalysisProvider } from "@/lib/providers/ai";
import {
  getWorkerHost,
  type AnalyzeClipsJobData,
  type JobExecutionContext,
} from "@/lib/queue/queues";

const log = createServiceLogger("worker-analyze");

export async function handleAnalyzeClips(
  data: AnalyzeClipsJobData,
  ctx?: JobExecutionContext
): Promise<void> {
  const { processingJobId, projectId } = data;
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
    throw createAbortError("Clip analysis aborted before start.");
  }

  await prisma.$transaction(async (tx) => {
    const started = await tx.processingJob.updateMany({
      where: {
        id: processingJobId,
        status: { not: "CANCELLED" },
      },
      data: {
        status: "PROCESSING",
        startedAt: dbJob.startedAt ?? new Date(),
        ...(ctx ? {} : { attempts: dbJob.attempts + 1 }),
        progress: 15,
        stageLabel: "Finding highlights",
        errorCode: null,
        errorMessage: null,
      },
    });
    if (
      started.count === 0 ||
      ctx?.signal.aborted ||
      host.isJobCancelled(processingJobId)
    ) {
      throw createAbortError("Clip analysis aborted before start.");
    }
    await tx.project.update({
      where: { id: projectId },
      data: { status: "ANALYZING" },
    });
  });

  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: {
        sourceVideo: true,
        transcriptSegments: { orderBy: { segmentIndex: "asc" } },
      },
    });

    if (!project || !project.sourceVideo) {
      throw new Error("Project or source video not found for clip analysis.");
    }
    if (project.transcriptSegments.length === 0) {
      throw new Error("No transcript segments available for highlight analysis.");
    }

    const durationSec =
      project.sourceVideo.durationSec ??
      project.transcriptSegments[project.transcriptSegments.length - 1].endSec;

    const provider = getClipAnalysisProvider();
    const analysis = await analyzeTranscriptForClips(
      {
        projectId,
        projectTitle: project.title,
        videoDurationSec: durationSec,
        segments: project.transcriptSegments.map((s) => ({
          segmentIndex: s.segmentIndex,
          startSec: s.startSec,
          endSec: s.endSec,
          text: s.text,
          speaker: s.speaker,
        })),
        targetMinCandidates: 5,
        targetMaxCandidates: 15,
      },
      provider
    );

    if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
      throw createAbortError("Clip analysis aborted.");
    }

    await (ctx
      ? ctx.updateProgress(75)
      : prisma.processingJob.update({
          where: { id: processingJobId },
          data: { progress: 75 },
        }));

    await prisma.$transaction(async (tx) => {
      if (ctx?.signal.aborted || host.isJobCancelled(processingJobId)) {
        throw createAbortError("Clip analysis aborted before committing.");
      }

      // Preserve candidates already approved or rendered by creator when re-running
      await tx.clipCandidate.deleteMany({
        where: {
          projectId,
          status: "PROPOSED",
        },
      });

      for (const item of analysis.candidates) {
        const overlappingSegments = project.transcriptSegments
          .filter((s) => s.endSec > item.startSec && s.startSec < item.endSec)
          .map((s, idx) => ({
            id: `cue-${idx + 1}`,
            startSec: Math.max(item.startSec, s.startSec),
            endSec: Math.min(item.endSec, s.endSec),
            text: s.text,
          }));

        const candidate = await tx.clipCandidate.create({
          data: {
            projectId,
            title: item.title,
            startSec: item.startSec,
            endSec: item.endSec,
            durationSec: item.durationSec,
            transcriptExcerpt: item.transcriptExcerpt,
            selectionReason: item.selectionReason,
            score: item.score,
            tags: item.tags,
            status: "PROPOSED",
            suggestedCropMode: item.suggestedCropMode,
            aiProvider: analysis.provider,
            aiModel: analysis.model,
            isRecommendation: true,
          },
        });

        await tx.clipEdit.create({
          data: {
            candidateId: candidate.id,
            startSec: item.startSec,
            endSec: item.endSec,
            titleText: item.title,
            captionSegmentsJson: overlappingSegments,
            captionTheme: "CLEAN",
            cropMode: item.suggestedCropMode,
            aspectRatio: "9:16",
            normalizeAudio: true,
          },
        });
      }

      const hasCompletedRender =
        (await tx.renderOutput.count({
          where: { projectId, status: "SUCCEEDED" },
        })) > 0;

      await tx.project.update({
        where: { id: projectId },
        data: { status: hasCompletedRender ? "COMPLETE" : "READY_FOR_REVIEW" },
      });

      const completed = await tx.processingJob.updateMany({
        where: {
          id: processingJobId,
          status: { not: "CANCELLED" },
        },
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
            provider: analysis.provider,
            model: analysis.model,
            chunksProcessed: analysis.chunksProcessed,
            candidateCount: analysis.candidates.length,
          },
        },
      });
      if (completed.count === 0) {
        throw createAbortError("Clip analysis cancelled during completion.");
      }
    });

    log.info({
      event: "analyze.succeeded",
      projectId,
      jobId: processingJobId,
      candidateCount: analysis.candidates.length,
      provider: analysis.provider,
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
      log.info({
        event: "analyze.cancelled",
        projectId,
        jobId: processingJobId,
      });
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "Highlight analysis failed.";
    const willRetry =
      Boolean(ctx) &&
      Boolean(latest && latest.attempts < latest.maxAttempts);

    if (!willRetry) {
      await prisma.$transaction(async (tx) => {
        const failed = await tx.processingJob.updateMany({
          where: { id: processingJobId, status: { not: "CANCELLED" } },
          data: {
            status: "FAILED",
            stageLabel: "Failed",
            errorCode: "ANALYSIS_FAILED",
            errorMessage: message.slice(0, 1000),
            completedAt: new Date(),
            durationMs: Date.now() - startedAt,
            workerId: null,
            heartbeatAt: null,
            nextRunAt: null,
          },
        });
        if (failed.count > 0) {
          await tx.project.update({
            where: { id: projectId },
            data: { status: "FAILED" },
          });
        }
      });
    }

    log.error({
      event: "analyze.failed",
      projectId,
      jobId: processingJobId,
      error: message,
      willRetry,
    });
    throw err;
  }
}
