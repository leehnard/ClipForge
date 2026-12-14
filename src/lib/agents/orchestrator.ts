import { randomUUID } from "crypto";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import type { AgentRole, AgentTask, Prisma } from "@prisma/client";
import type { TimelineSegment } from "@/lib/analysis/chunker";
import { prisma } from "@/lib/db";
import { extractVideoThumbnail } from "@/lib/ffmpeg/thumbnails";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { getStorageAdapter } from "@/lib/storage";
import { resolveAspectRatioDimensions } from "@/lib/ffmpeg/crop";
import {
  detectStreamLayoutForClip,
  detectWebcamForVideo,
  type WebcamDetectionResult,
} from "@/lib/ffmpeg/stream-layout-detector";
import { isPlaceholderTranscriptSegments } from "@/lib/providers/transcript/status";
import { mapEditingStyleToReferenceStyle } from "@/lib/styles/reference-styles";
import type { StreamLayoutConfig } from "@/lib/validation/clip";
import { DEFAULT_RENDER_SETTINGS } from "@/lib/validation/clip";
import { resolveActiveAgentProvider } from "./provider";
import { runCaptionAgentForClips } from "./specialists/caption-agent";
import { runClipSelectionAgent } from "./specialists/clip-selection-agent";
import { runCreativeReviewForClip } from "./specialists/creative-review-agent";
import { runEditingAgentForClips } from "./specialists/editing-agent";
import { runProjectDirectorAgent } from "./specialists/project-director";
import { runPreRenderQc } from "./specialists/quality-control-agent";
import { runVideoAnalysisAgent } from "./specialists/video-analysis-agent";
import type {
  CaptionPlanOutput,
  ProjectEditingBrief,
  QcReport,
  StructuredEditPlan,
} from "./types";

const log = createServiceLogger("agent-orchestrator");

const ROLE_ORDER: Array<{ role: AgentRole; taskType: string }> = [
  { role: "PROJECT_DIRECTOR", taskType: "DIRECTOR_PLAN" },
  { role: "VIDEO_ANALYSIS", taskType: "VIDEO_ANALYSIS" },
  { role: "CLIP_SELECTION", taskType: "CLIP_SELECTION" },
  { role: "CAPTION", taskType: "CAPTION_PLAN" },
  { role: "EDITING", taskType: "EDIT_PLAN" },
  { role: "QUALITY_CONTROL", taskType: "PRE_RENDER_QC" },
];

async function isWorkflowCancelled(workflowRunId: string): Promise<boolean> {
  const run = await prisma.agentWorkflowRun.findUnique({
    where: { id: workflowRunId },
    select: { status: true },
  });
  return !run || run.status === "CANCELLED";
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}

export interface RunProjectPipelineInput {
  projectId: string;
  processingJobId?: string;
  workflowRunId?: string;
  editingInstructionsOverride?: string;
  signal?: AbortSignal;
}

export interface RunProjectPipelineResult {
  workflowRunId: string;
  candidateCount: number;
  status: "WAITING_FOR_APPROVAL" | "CANCELLED";
}

export class AgentOrchestrator {
  static async createWorkflowTasks(
    workflowRunId: string,
    projectId: string,
    processingJobId?: string,
    providerName?: string
  ): Promise<Record<AgentRole, AgentTask>> {
    const existing = await prisma.agentTask.findMany({
      where: { workflowRunId },
      orderBy: { createdAt: "asc" },
    });

    if (existing.length === ROLE_ORDER.length) {
      const map = {} as Record<AgentRole, AgentTask>;
      for (const task of existing) {
        map[task.agentRole] = task;
      }
      return map;
    }

    await prisma.agentTask.deleteMany({ where: { workflowRunId } });
    const createdMap = {} as Record<AgentRole, AgentTask>;
    let prevId: string | null = null;

    for (const item of ROLE_ORDER) {
      const task: AgentTask = await prisma.agentTask.create({
        data: {
          projectId,
          workflowRunId,
          agentRole: item.role,
          taskType: item.taskType,
          status: "QUEUED",
          dependsOnTaskIds: prevId ? [prevId] : [],
          processingJobId: processingJobId ?? null,
          providerName: providerName ?? null,
          progress: 0,
          latestActivity: "Queued in orchestrator DAG",
        },
      });
      createdMap[item.role] = task;
      prevId = task.id;
    }

    return createdMap;
  }

  static async cancelWorkflow(
    projectId: string,
    workflowRunId?: string
  ): Promise<void> {
    const targetRuns = await prisma.agentWorkflowRun.findMany({
      where: {
        projectId,
        ...(workflowRunId ? { id: workflowRunId } : {}),
        status: { in: ["QUEUED", "RUNNING"] },
      },
      select: { id: true },
    });

    const ids = targetRuns.map((r) => r.id);
    if (ids.length === 0) return;

    await prisma.$transaction([
      prisma.agentWorkflowRun.updateMany({
        where: { id: { in: ids } },
        data: {
          status: "CANCELLED",
          currentStage: "Cancelled by creator",
          completedAt: new Date(),
        },
      }),
      prisma.agentTask.updateMany({
        where: {
          workflowRunId: { in: ids },
          status: { in: ["IDLE", "QUEUED", "WORKING"] },
        },
        data: {
          status: "CANCELLED",
          latestActivity: "Cancelled by user",
          completedAt: new Date(),
        },
      }),
    ]);
  }

  static async runProjectPipeline(
    input: RunProjectPipelineInput
  ): Promise<RunProjectPipelineResult> {
    const { projectId, processingJobId } = input;
    const { provider, fallback, summary: runtimeSummary } =
      await resolveActiveAgentProvider();

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: {
        sourceVideo: true,
        transcriptSegments: { orderBy: { segmentIndex: "asc" } },
      },
    });

    if (!project || !project.sourceVideo) {
      throw new Error("Project or source video missing for agent workflow.");
    }
    if (project.transcriptSegments.length === 0) {
      throw new Error("Transcript segments missing; transcribe video first.");
    }

    const editingInstructions =
      input.editingInstructionsOverride ??
      project.editingInstructions ??
      project.description ??
      "Find high-retention moments with clear hooks and standalone context.";

    const durationSec =
      project.sourceVideo.durationSec ??
      project.transcriptSegments[project.transcriptSegments.length - 1].endSec;

    const brief: ProjectEditingBrief = {
      projectId: project.id,
      projectTitle: project.title,
      editingInstructions,
      targetPlatform: project.targetPlatform,
      outputAspectRatio: resolveAspectRatioDimensions(project.outputAspectRatio)
        .aspectRatio,
      editingStyle: project.editingStyle,
      defaultCaptionTheme: project.defaultCaptionTheme,
      desiredClipCount: Math.max(1, Math.min(12, project.desiredClipCount)),
      videoDurationSec: durationSec,
      sourceWidth: project.sourceVideo.width,
      sourceHeight: project.sourceVideo.height,
      transcriptionLanguage: project.transcriptionLanguage ?? null,
    };

    const isPlaceholderTranscript = isPlaceholderTranscriptSegments(
      project.transcriptSegments
    );

    const workflowRun = input.workflowRunId
      ? await prisma.agentWorkflowRun.update({
          where: { id: input.workflowRunId },
          data: {
            status: "RUNNING",
            providerName: provider.id,
            providerMode: runtimeSummary.activeProviderLabel,
            editingInstructions,
            currentStage: "Project Director planning workflow",
            startedAt: new Date(),
            errorMessage: null,
          },
        })
      : await prisma.agentWorkflowRun.create({
          data: {
            projectId,
            status: "RUNNING",
            providerName: provider.id,
            providerMode: runtimeSummary.activeProviderLabel,
            editingInstructions,
            currentStage: "Project Director planning workflow",
            startedAt: new Date(),
          },
        });

    const taskMap = await AgentOrchestrator.createWorkflowTasks(
      workflowRun.id,
      projectId,
      processingJobId,
      provider.id
    );

    const updateJobProgress = async (pct: number, stageLabel: string) => {
      if (!processingJobId) return;
      await prisma.processingJob
        .update({
          where: { id: processingJobId },
          data: { progress: pct, stageLabel },
        })
        .catch(() => undefined);
    };

    const markTaskWorking = async (role: AgentRole, activity: string, inputData?: unknown) => {
      await prisma.agentTask.update({
        where: { id: taskMap[role].id },
        data: {
          status: "WORKING",
          progress: 20,
          attempts: { increment: 1 },
          startedAt: new Date(),
          latestActivity: activity,
          ...(inputData !== undefined ? { inputJson: toJsonValue(inputData) } : {}),
        },
      });
    };

    const markTaskCompleted = async (
      role: AgentRole,
      params: {
        providerName: string;
        summary: string;
        outputData: unknown;
        durationMs: number;
      }
    ) => {
      await prisma.agentTask.update({
        where: { id: taskMap[role].id },
        data: {
          status: "COMPLETED",
          providerName: params.providerName,
          progress: 100,
          summary: params.summary,
          latestActivity: params.summary,
          outputJson: toJsonValue(params.outputData),
          completedAt: new Date(),
          durationMs: params.durationMs,
        },
      });
    };

    const segments: TimelineSegment[] = project.transcriptSegments.map((s) => ({
      segmentIndex: s.segmentIndex,
      startSec: s.startSec,
      endSec: s.endSec,
      text: s.text,
      speaker: s.speaker,
    }));

    const storage = getStorageAdapter();
    let tempThumbDir: string | null = null;
    let localSourcePath: string | null = null;

    try {
      try {
        const head = await storage.headObject(project.sourceVideo.storageKey);
        if (head && head.sizeBytes > 0) {
          tempThumbDir = await fsp.mkdtemp(path.join(os.tmpdir(), "clipforge-thumbs-"));
          const ext = path.extname(project.sourceVideo.originalFilename) || ".mp4";
          localSourcePath = path.join(tempThumbDir, `source${ext}`);
          await storage.downloadToLocalFile(project.sourceVideo.storageKey, localSourcePath);
        }
      } catch (err) {
        if (isAbortError(err) || input.signal?.aborted) {
          throw err;
        }
        localSourcePath = null;
      }

      const checkCancelled = async () => {
        if (input.signal?.aborted) {
          throw createAbortError("Agent workflow aborted.");
        }
        return await isWorkflowCancelled(workflowRun.id);
      };

      // 1. Project Director
      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }

      await prisma.project.update({
        where: { id: projectId },
        data: { status: "PLANNING" },
      });
      await updateJobProgress(10, "Project Director planning");
      await markTaskWorking("PROJECT_DIRECTOR", "Interpreting editing brief and workflow DAG", brief);

      const directorRes = await runProjectDirectorAgent({
        provider,
        fallback,
        workflowRunId: workflowRun.id,
        brief,
        signal: input.signal,
        jobId: processingJobId,
      });

      await prisma.agentWorkflowRun.update({
        where: { id: workflowRun.id },
        data: {
          planJson: toJsonValue(directorRes.plan),
          currentStage: "Video Analysis scanning transcript",
        },
      });
      await markTaskCompleted("PROJECT_DIRECTOR", {
        providerName: directorRes.providerId,
        summary: directorRes.summary,
        outputData: directorRes.plan,
        durationMs: directorRes.durationMs,
      });

      // 2. Video Analysis Agent + Visual Streaming/Webcam Detection
      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }
      await prisma.project.update({
        where: { id: projectId },
        data: { status: "ANALYZING" },
      });
      await updateJobProgress(30, "Video Analysis identifying highlights & framing");
      await markTaskWorking(
        "VIDEO_ANALYSIS",
        `Analyzing ${segments.length} transcript segments & visual frame layout`,
        { segmentCount: segments.length, videoDurationSec: durationSec }
      );

      const srcW = project.sourceVideo.width ?? 0;
      const srcH = project.sourceVideo.height ?? 0;
      const isLandscape = srcW > 0 && srcH > 0 && srcW / srcH >= 1.35;
      const explicitStreamInstruction = /stream|webcam|facecam|gameplay|split/i.test(
        editingInstructions
      );

      let webcamDetection: WebcamDetectionResult | null = null;
      if (localSourcePath && isLandscape) {
        try {
          webcamDetection = await detectWebcamForVideo({
            videoPath: localSourcePath,
            srcWidth: srcW,
            srcHeight: srcH,
            totalDurationSec: durationSec,
            anchorSec: segments[0]?.startSec ?? 0,
            signal: input.signal,
            jobId: processingJobId,
          });
        } catch (err) {
          if (isAbortError(err) || input.signal?.aborted) {
            throw err;
          }
          webcamDetection = null;
        }
      }

      const analysisRes = await runVideoAnalysisAgent({
        provider,
        fallback,
        workflowRunId: workflowRun.id,
        brief,
        directorPlan: directorRes.plan,
        segments,
        signal: input.signal,
        jobId: processingJobId,
      });

      const visualNote = webcamDetection
        ? webcamDetection.found
          ? ` Visual scan detected streaming layout (${webcamDetection.side} webcam PiP, confidence ${(webcamDetection.confidence * 100).toFixed(0)}%).`
          : ` Visual scan: standard framing.`
        : "";

      await markTaskCompleted("VIDEO_ANALYSIS", {
        providerName: analysisRes.providerId,
        summary: `${analysisRes.summary}${visualNote}`,
        outputData: {
          candidateCount: analysisRes.candidates.length,
          visualLayout: webcamDetection
            ? {
                detected: webcamDetection.found,
                webcamSide: webcamDetection.side,
                confidence: webcamDetection.confidence,
                reason: webcamDetection.reason,
              }
            : null,
          candidates: analysisRes.candidates.map((c) => ({
            title: c.title,
            startSec: c.startSec,
            endSec: c.endSec,
            score: c.score,
          })),
        },
        durationMs: analysisRes.durationMs,
      });

      // 3. Clip Selection Agent
      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }
      await updateJobProgress(50, "Clip Selection ranking highlights");
      await prisma.agentWorkflowRun.update({
        where: { id: workflowRun.id },
        data: { currentStage: "Clip Selection ranking candidates" },
      });
      await markTaskWorking(
        "CLIP_SELECTION",
        `Evaluating ${analysisRes.candidates.length} candidates for ${brief.targetPlatform}`,
        { candidateCount: analysisRes.candidates.length }
      );

      const selectionRes = await runClipSelectionAgent({
        provider,
        fallback,
        workflowRunId: workflowRun.id,
        brief,
        candidates: analysisRes.candidates,
        signal: input.signal,
        jobId: processingJobId,
      });

      await markTaskCompleted("CLIP_SELECTION", {
        providerName: selectionRes.providerId,
        summary: selectionRes.summary,
        outputData: {
          selected: selectionRes.selected.map((s) => ({
            candidateKey: s.candidateKey,
            rank: s.rank,
            title: s.title,
            startSec: s.startSec,
            endSec: s.endSec,
            confidenceScore: s.confidenceScore,
          })),
        },
        durationMs: selectionRes.durationMs,
      });

      // Compute per-clip visual stream layout + 2D subject tracking & reaction beat timestamps
      const streamLayoutsByClip = new Map<string, StreamLayoutConfig>();
      const hasWebcamByClip = new Map<string, boolean>();
      const beatsByClip = new Map<string, number[]>();
      const refStyleId = mapEditingStyleToReferenceStyle(brief.editingStyle);
      const wantsSubjectOrSplitAnalysis =
        Boolean(webcamDetection?.found) ||
        explicitStreamInstruction ||
        refStyleId === "viral_reaction_cut" ||
        refStyleId === "streamer_split_pro" ||
        refStyleId === "subject_spotlight";

      if (localSourcePath && isLandscape && wantsSubjectOrSplitAnalysis) {
        for (const clip of selectionRes.selected) {
          if (input.signal?.aborted) {
            throw createAbortError("Agent workflow aborted.");
          }
          try {
            const clipDetect = await detectStreamLayoutForClip({
              videoPath: localSourcePath,
              srcWidth: srcW,
              srcHeight: srcH,
              totalDurationSec: durationSec,
              startSec: clip.startSec,
              endSec: clip.endSec,
              aspectRatio: clip.suggestedAspectRatio ?? brief.outputAspectRatio,
              forceDetect: Boolean(
                explicitStreamInstruction ||
                  refStyleId === "streamer_split_pro" ||
                  refStyleId === "subject_spotlight" ||
                  refStyleId === "viral_reaction_cut"
              ),
              precomputedWebcam: webcamDetection,
              signal: input.signal,
              jobId: processingJobId,
            });
            hasWebcamByClip.set(clip.candidateKey, clipDetect.isStreamingLayout);
            if (clipDetect.suggestedBeatTimestampsSec.length > 0) {
              beatsByClip.set(
                clip.candidateKey,
                clipDetect.suggestedBeatTimestampsSec
              );
            }
            if (clipDetect.suggestedStreamLayout) {
              streamLayoutsByClip.set(
                clip.candidateKey,
                clipDetect.suggestedStreamLayout
              );
            }
          } catch (err) {
            if (isAbortError(err) || input.signal?.aborted) {
              throw err;
            }
            // Non-fatal per clip
          }
        }
      }

      const anyStreamingWebcam = Array.from(hasWebcamByClip.values()).some(Boolean);

      // 4. Caption Agent
      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }
      await updateJobProgress(65, "Caption Agent styling subtitles");
      await prisma.agentWorkflowRun.update({
        where: { id: workflowRun.id },
        data: { currentStage: "Caption Agent preparing timed subtitles" },
      });
      await markTaskWorking(
        "CAPTION",
        `Preparing ${brief.defaultCaptionTheme} captions for ${selectionRes.selected.length} clips`
      );

      const captionRes = await runCaptionAgentForClips({
        provider,
        fallback,
        workflowRunId: workflowRun.id,
        brief,
        clips: selectionRes.selected,
        segments,
        isPlaceholderTranscript,
        isStreamingLayout: anyStreamingWebcam,
        signal: input.signal,
        jobId: processingJobId,
      });

      await markTaskCompleted("CAPTION", {
        providerName: captionRes.providerId,
        summary: captionRes.summary,
        outputData: Array.from(captionRes.captionPlans.values()).map((cp) => ({
          candidateKey: cp.candidateKey,
          theme: cp.captionTheme,
          position: cp.captionPosition,
          cueCount: cp.cues.length,
          emphasisWords: cp.emphasisWords,
          isPlaceholderTranscript,
        })),
        durationMs: captionRes.durationMs,
      });

      // 5 & 6. Editing Agent <-> Quality Control Agent (bounded revision loop)
      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }

      let editPlans = new Map<string, StructuredEditPlan>();
      let qcReports = new Map<string, QcReport>();
      let qcFeedbackByClip = new Map<string, string[]>();
      let revision = 0;
      const maxRevisions = workflowRun.maxRevisions;

      while (revision <= maxRevisions) {
        if (await checkCancelled()) {
          await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
          return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
        }
        await updateJobProgress(
          75 + revision * 4,
          revision === 0
            ? "Editing Agent generating edit plans"
            : `Editing Agent revising plan (pass ${revision})`
        );
        await prisma.agentWorkflowRun.update({
          where: { id: workflowRun.id },
          data: {
            revisionCount: revision,
            currentStage:
              revision === 0
                ? "Editing Agent assembling edit plans"
                : `Editing Agent auto-revising (${revision}/${maxRevisions})`,
          },
        });

        await markTaskWorking(
          "EDITING",
          revision === 0
            ? `Generating structured edit plans for ${selectionRes.selected.length} clips`
            : `Revising edit plans based on Quality Control feedback (attempt ${revision})`
        );

        const editRes = await runEditingAgentForClips({
          provider,
          fallback,
          workflowRunId: workflowRun.id,
          brief,
          clips: selectionRes.selected,
          captionPlans: captionRes.captionPlans,
          streamLayoutsByClip,
          hasWebcamByClip,
          beatsByClip,
          qcFeedbackByClip: qcFeedbackByClip.size > 0 ? qcFeedbackByClip : undefined,
          signal: input.signal,
          jobId: processingJobId,
        });
        editPlans = editRes.editPlans;

        await markTaskCompleted("EDITING", {
          providerName: editRes.providerId,
          summary: editRes.summary,
          outputData: Array.from(editPlans.values()),
          durationMs: editRes.durationMs,
        });

        // Pre-Render Quality Control
        await updateJobProgress(86, "Quality Control checking edit plans");
        await prisma.agentWorkflowRun.update({
          where: { id: workflowRun.id },
          data: { currentStage: "Quality Control validating boundaries and assets" },
        });
        await markTaskWorking("QUALITY_CONTROL", "Validating clip bounds, captions, and assets");

        const qcStarted = Date.now();
        qcReports = new Map<string, QcReport>();
        const nextFeedback = new Map<string, string[]>();
        let anyFailed = false;
        let allFixable = true;

        for (const clip of selectionRes.selected) {
          const plan = editPlans.get(clip.candidateKey);
          const cap = captionRes.captionPlans.get(clip.candidateKey);
          if (!plan || !cap) continue;

          const report = await runPreRenderQc({
            plan,
            sourceStorageKey: project.sourceVideo.storageKey,
            sourceDurationSec: durationSec,
            captionCues: cap.cues,
            storage,
            isPlaceholderTranscript,
          });
          qcReports.set(clip.candidateKey, report);

          if (!report.passed) {
            anyFailed = true;
            if (!report.fixable) {
              allFixable = false;
            }
            nextFeedback.set(
              clip.candidateKey,
              report.issues.filter((i) => i.severity === "error").map((i) => i.message)
            );
          }
        }

        const passedCount = Array.from(qcReports.values()).filter((r) => r.passed).length;
        const qcSummary = anyFailed
          ? `QC flagged ${qcReports.size - passedCount} clip(s) on pass ${revision + 1}.`
          : `Pre-render QC passed for all ${passedCount} clip(s).`;

        await markTaskCompleted("QUALITY_CONTROL", {
          providerName: "deterministic-qc",
          summary: qcSummary,
          outputData: Array.from(qcReports.entries()).map(([key, r]) => ({
            candidateKey: key,
            ...r,
          })),
          durationMs: Date.now() - qcStarted,
        });

        if (!anyFailed) break;
        if (!allFixable || revision >= maxRevisions) break;

        qcFeedbackByClip = nextFeedback;
        revision += 1;
      }

      // Extract real JPEG thumbnails for selected clips using already-downloaded localSourcePath
      const candidateThumbKeys = new Map<string, string>();
      if (localSourcePath && tempThumbDir) {
        try {
          for (const clip of selectionRes.selected) {
            if (input.signal?.aborted) {
              throw createAbortError("Agent workflow aborted.");
            }
            const thumbLocal = path.join(tempThumbDir, `${clip.candidateKey}.jpg`);
            const midTs = Number(((clip.startSec + clip.endSec) / 2).toFixed(2));
            try {
              await extractVideoThumbnail(localSourcePath, midTs, thumbLocal, {
                signal: input.signal,
                jobId: processingJobId,
              });
              const thumbKey = `projects/${projectId}/thumbnails/${clip.candidateKey}-${randomUUID().slice(0, 6)}.jpg`;
              await storage.putFileFromPath(thumbKey, thumbLocal, "image/jpeg");
              candidateThumbKeys.set(clip.candidateKey, thumbKey);
            } catch (err) {
              if (isAbortError(err) || input.signal?.aborted) {
                throw err;
              }
              // Non-fatal: continue if individual thumbnail frame fails
            }
          }
        } catch (err) {
          if (isAbortError(err) || input.signal?.aborted) {
            throw err;
          }
          // Non-fatal if storage thumbnail extraction is skipped
        }
      }

      if (await checkCancelled()) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        return { workflowRunId: workflowRun.id, candidateCount: 0, status: "CANCELLED" };
      }

      // Persist candidates, edit plans, QC metadata, and transition workflow to WAITING_FOR_APPROVAL
      await prisma.$transaction(async (tx) => {
        if (input.signal?.aborted) {
          throw createAbortError("Agent workflow aborted before persisting.");
        }
        if (processingJobId) {
          const jobRow = await tx.processingJob.findUnique({
            where: { id: processingJobId },
            select: { status: true },
          });
          if (jobRow?.status === "CANCELLED") {
            throw createAbortError("ProcessingJob cancelled before persisting.");
          }
        }
        const wfRow = await tx.agentWorkflowRun.findUnique({
          where: { id: workflowRun.id },
          select: { status: true },
        });
        if (!wfRow || wfRow.status === "CANCELLED") {
          throw createAbortError("Workflow cancelled before persisting.");
        }
        await tx.clipCandidate.deleteMany({
          where: {
            projectId,
            status: "PROPOSED",
          },
        });

        for (const clip of selectionRes.selected) {
          const cap: CaptionPlanOutput | undefined = captionRes.captionPlans.get(
            clip.candidateKey
          );
          const editPlan = editPlans.get(clip.candidateKey);
          const streamLayout = streamLayoutsByClip.get(clip.candidateKey) ?? null;
          const qcReport = qcReports.get(clip.candidateKey);
          const thumbKey = candidateThumbKeys.get(clip.candidateKey) ?? null;

          const startSec = editPlan?.startSec ?? clip.startSec;
          const endSec = editPlan?.endSec ?? clip.endSec;

          const createdCand = await tx.clipCandidate.create({
            data: {
              projectId,
              title: editPlan?.titleText ?? clip.title,
              description: clip.description,
              startSec,
              endSec,
              durationSec: Number((endSec - startSec).toFixed(2)),
              transcriptExcerpt: clip.transcriptExcerpt,
              selectionReason: `${clip.selectionReason} ${clip.selectionNotes}`.trim(),
              score: clip.score,
              confidenceScore: clip.confidenceScore,
              rank: clip.rank,
              tags: clip.tags,
              status: "PROPOSED",
              suggestedAspectRatio: editPlan?.aspectRatio ?? clip.suggestedAspectRatio,
              suggestedCropMode: editPlan?.cropMode ?? clip.suggestedCropMode,
              suggestedCropJson: streamLayout ? toJsonValue(streamLayout) : undefined,
              thumbnailKey: thumbKey,
              editPlanJson: editPlan ? toJsonValue(editPlan) : undefined,
              qcStatus: qcReport ? (qcReport.passed ? "PASSED" : "FAILED") : "PASSED",
              qcNotesJson: qcReport ? toJsonValue(qcReport) : undefined,
              aiProvider: analysisRes.providerId,
              aiModel: analysisRes.model,
              isRecommendation: true,
            },
          });

          const initialCreativeSuggestions = runCreativeReviewForClip({
            candidateId: createdCand.id,
            startSec,
            endSec,
            title: editPlan?.titleText ?? clip.title,
            transcriptExcerpt: clip.transcriptExcerpt,
            score: clip.score,
            aspectRatio: editPlan?.aspectRatio ?? brief.outputAspectRatio,
            cropMode: editPlan?.cropMode ?? clip.suggestedCropMode,
            captionTheme: editPlan?.captionStyle ?? brief.defaultCaptionTheme,
            normalizeAudio: editPlan?.normalizeAudio ?? true,
            sourceWidth: brief.sourceWidth,
            sourceHeight: brief.sourceHeight,
            renderSettings: editPlan?.renderSettings ?? { ...DEFAULT_RENDER_SETTINGS },
            streamLayout,
            captionCues: cap?.cues ?? [],
          });

          if (initialCreativeSuggestions.length > 0) {
            const enrichedPlan = {
              ...(editPlan ?? {}),
              creativeSuggestions: initialCreativeSuggestions,
            };
            await tx.clipCandidate.update({
              where: { id: createdCand.id },
              data: { editPlanJson: toJsonValue(enrichedPlan) },
            });
          }

          await tx.clipEdit.create({
            data: {
              candidateId: createdCand.id,
              startSec,
              endSec,
              titleText: editPlan?.titleText ?? clip.title,
              captionSegmentsJson: toJsonValue(cap?.cues ?? []),
              captionTheme: editPlan?.captionStyle ?? brief.defaultCaptionTheme,
              cropMode: editPlan?.cropMode ?? clip.suggestedCropMode,
              aspectRatio: editPlan?.aspectRatio ?? brief.outputAspectRatio,
              normalizeAudio: editPlan?.normalizeAudio ?? true,
              renderSettingsJson: editPlan?.renderSettings
                ? toJsonValue(editPlan.renderSettings)
                : undefined,
            },
          });
        }

        const hasCompletedRender =
          (await tx.renderOutput.count({
            where: { projectId, status: "SUCCEEDED" },
          })) > 0;

        await tx.project.update({
          where: { id: projectId },
          data: {
            status: hasCompletedRender ? "COMPLETE" : "READY_FOR_REVIEW",
          },
        });

        await tx.agentTask.update({
          where: { id: taskMap.PROJECT_DIRECTOR.id },
          data: {
            status: "WAITING_FOR_APPROVAL",
            latestActivity: `Prepared ${selectionRes.selected.length} clip(s) — awaiting creator review & render approval.`,
          },
        });

        await tx.agentWorkflowRun.update({
          where: { id: workflowRun.id },
          data: {
            status: "WAITING_FOR_APPROVAL",
            currentStage: "Waiting for user review and clip approval",
            completedAt: new Date(),
          },
        });
      });

      await updateJobProgress(100, "Ready for review");

      log.info({
        event: "orchestrator.completed",
        projectId,
        workflowRunId: workflowRun.id,
        provider: provider.id,
        candidateCount: selectionRes.selected.length,
      });

      return {
        workflowRunId: workflowRun.id,
        candidateCount: selectionRes.selected.length,
        status: "WAITING_FOR_APPROVAL",
      };
    } catch (err) {
      if (
        input.signal?.aborted ||
        isAbortError(err) ||
        (await isWorkflowCancelled(workflowRun.id))
      ) {
        await AgentOrchestrator.cancelWorkflow(projectId, workflowRun.id);
        if (input.signal?.aborted || isAbortError(err)) {
          throw isAbortError(err)
            ? err
            : createAbortError("Agent workflow aborted.");
        }
        return {
          workflowRunId: workflowRun.id,
          candidateCount: 0,
          status: "CANCELLED",
        };
      }
      const msg =
        err instanceof Error ? err.message : "Agent workflow orchestration failed.";
      await prisma.$transaction([
        prisma.agentWorkflowRun.update({
          where: { id: workflowRun.id },
          data: {
            status: "FAILED",
            currentStage: "Failed",
            errorMessage: msg.slice(0, 1000),
            completedAt: new Date(),
          },
        }),
        prisma.agentTask.updateMany({
          where: {
            workflowRunId: workflowRun.id,
            status: { in: ["QUEUED", "WORKING"] },
          },
          data: {
            status: "FAILED",
            errorCode: "ORCHESTRATION_FAILED",
            errorMessage: msg.slice(0, 1000),
            completedAt: new Date(),
          },
        }),
        prisma.project.update({
          where: { id: projectId },
          data: { status: "FAILED" },
        }),
      ]);

      log.error({
        event: "orchestrator.failed",
        projectId,
        workflowRunId: workflowRun.id,
        error: msg,
      });
      throw err;
    } finally {
      if (tempThumbDir) {
        await fsp.rm(tempThumbDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
