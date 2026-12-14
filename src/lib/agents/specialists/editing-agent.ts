import { createAbortError } from "@/lib/process-registry";
import type { StreamLayoutConfig } from "@/lib/validation/clip";
import { DeterministicStudioAgentProvider } from "../providers/deterministic-provider";
import { validateStructuredEditPlan, wrapUntrustedContent } from "../schemas";
import type {
  AgentProvider,
  CaptionPlanOutput,
  ProjectEditingBrief,
  SelectedClipRecommendation,
  StructuredEditPlan,
} from "../types";

const EDITING_SYSTEM_PROMPT = `You are the Editing Agent for ClipForge AI Clip Studio.
Your responsibilities:
- Convert the editing brief, selected highlight boundaries, and caption configuration into a strictly validated structured edit plan JSON for FFmpeg rendering.
- Configure aspectRatio, cropMode, captionStyle, audio normalization, and fade transitions.
- NEVER emit shell commands or arbitrary file paths.`;

const EDIT_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    clipId: { type: "string" },
    titleText: { type: "string" },
    startSec: { type: "number" },
    endSec: { type: "number" },
    aspectRatio: {
      type: "string",
      enum: ["9:16", "1:1", "4:5", "3:4", "16:9", "custom"],
    },
    cropMode: {
      type: "string",
      enum: ["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"],
    },
    captionStyle: { type: "string", enum: ["CLEAN", "BOLD", "WORD_BY_WORD"] },
    captionPosition: { type: "string", enum: ["bottom", "center", "top"] },
    captionPrimaryColor: { type: "string" },
    captionHighlightColor: { type: "string" },
    emphasisWords: { type: "array", items: { type: "string" } },
    normalizeAudio: { type: "boolean" },
    transitionIn: { type: "string", enum: ["none", "fade"] },
    transitionOut: { type: "string", enum: ["none", "fade"] },
    transitionDurationSec: { type: "number" },
    targetPlatform: { type: "string" },
  },
  required: [
    "clipId",
    "titleText",
    "startSec",
    "endSec",
    "aspectRatio",
    "cropMode",
    "captionStyle",
    "normalizeAudio",
    "transitionIn",
    "transitionOut",
    "transitionDurationSec",
    "targetPlatform",
  ],
};

export async function runEditingAgentForClips(params: {
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  workflowRunId: string;
  brief: ProjectEditingBrief;
  clips: SelectedClipRecommendation[];
  captionPlans: Map<string, CaptionPlanOutput>;
  streamLayoutsByClip?: Map<string, StreamLayoutConfig>;
  hasWebcamByClip?: Map<string, boolean>;
  beatsByClip?: Map<string, number[]>;
  qcFeedbackByClip?: Map<string, string[]>;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  editPlans: Map<string, StructuredEditPlan>;
  providerId: string;
  model: string;
  summary: string;
  durationMs: number;
}> {
  if (params.signal?.aborted) {
    throw createAbortError("Editing Agent aborted.");
  }

  const editPlans = new Map<string, StructuredEditPlan>();
  let totalDurationMs = 0;
  let usedProviderId: string = params.provider.id;
  let usedModel: string = params.provider.modelName;

  for (const clip of params.clips) {
    if (params.signal?.aborted) {
      throw createAbortError("Editing Agent aborted.");
    }
    const captionPlan = params.captionPlans.get(clip.candidateKey);
    if (!captionPlan) continue;

    const streamLayout = params.streamLayoutsByClip?.get(clip.candidateKey) ?? null;
    const hasWebcam =
      params.hasWebcamByClip?.get(clip.candidateKey) ?? Boolean(streamLayout);
    const beatTimestampsSec = params.beatsByClip?.get(clip.candidateKey) ?? [];
    const useStreamSplit =
      Boolean(streamLayout) &&
      hasWebcam &&
      (clip.suggestedAspectRatio ?? params.brief.outputAspectRatio) !== "16:9";

    const qcFeedback = params.qcFeedbackByClip?.get(clip.candidateKey);
    const handle = await params.provider.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "EDITING",
      taskType: "EDIT_PLAN",
      payload: {
        candidateKey: clip.candidateKey,
        hasQcFeedback: Boolean(qcFeedback?.length),
        streamSplitDetected: useStreamSplit,
      },
    });

    const userPrompt = [
      `clipId: ${clip.candidateKey}`,
      `titleText: ${wrapUntrustedContent("CLIP_TITLE", clip.title)}`,
      `startSec: ${clip.startSec}, endSec: ${clip.endSec} (source duration: ${params.brief.videoDurationSec})`,
      `Target Aspect Ratio: ${params.brief.outputAspectRatio}, Platform: ${params.brief.targetPlatform}, Style: ${params.brief.editingStyle}`,
      `Caption Plan: style=${captionPlan.captionTheme}, pos=${useStreamSplit ? "bottom" : captionPlan.captionPosition}`,
      useStreamSplit && streamLayout
        ? `Visual Stream Layout Detected: split-screen webcam (${streamLayout.webcamSide} top) + tracked gameplay bottom (${streamLayout.gameplayTrack?.length ?? 0} keyframes).`
        : "",
      `Instructions: ${wrapUntrustedContent("EDITING_INSTRUCTIONS", params.brief.editingInstructions || "Clean balanced framing and normalized audio.")}`,
      qcFeedback?.length
        ? `Quality Control Issues To Fix:\n${qcFeedback.join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    let validatedPlan: StructuredEditPlan | null = null;

    if (params.provider.id !== "deterministic") {
      const execRes = await params.provider.executeTask({
        handle,
        systemPrompt: EDITING_SYSTEM_PROMPT,
        userPrompt,
        jsonSchema: EDIT_PLAN_JSON_SCHEMA,
        context: {
          brief: params.brief,
          candidate: clip,
          captionPlan,
          streamLayout,
          hasWebcam,
          beatTimestampsSec,
          qcFeedback,
        },
        signal: params.signal,
        jobId: params.jobId,
      });
      totalDurationMs += execRes.durationMs;

      if (params.signal?.aborted || execRes.status === "CANCELLED") {
        throw createAbortError("Editing Agent cancelled.");
      }

      if (execRes.status === "COMPLETED" && execRes.output) {
        const raw = execRes.output as Record<string, unknown>;
        const candidatePlan = {
          ...raw,
          clipId: clip.candidateKey,
          cropMode: useStreamSplit ? "AUTO" : raw.cropMode,
          captionPosition: useStreamSplit
            ? "bottom"
            : (raw.captionPosition ?? captionPlan.captionPosition),
          renderSettings: {
            captionPosition: useStreamSplit
              ? "bottom"
              : (raw.captionPosition ?? captionPlan.captionPosition),
            captionPrimaryColor:
              raw.captionPrimaryColor ?? captionPlan.captionPrimaryColor,
            captionHighlightColor:
              raw.captionHighlightColor ?? captionPlan.captionHighlightColor,
            emphasisWords: Array.isArray(raw.emphasisWords)
              ? raw.emphasisWords
              : captionPlan.emphasisWords,
            transitionIn: raw.transitionIn ?? "none",
            transitionOut: raw.transitionOut ?? "none",
            transitionDurationSec:
              typeof raw.transitionDurationSec === "number"
                ? raw.transitionDurationSec
                : 0.25,
            layoutMode: useStreamSplit ? "stream_split" : "single",
            streamLayout: useStreamSplit ? streamLayout : null,
          },
        };
        const check = validateStructuredEditPlan(
          candidatePlan,
          params.brief.videoDurationSec
        );
        if (check.valid) {
          validatedPlan = check.plan;
          usedProviderId = execRes.providerId;
          usedModel = execRes.model;
        }
      }
    }

    if (!validatedPlan) {
      if (params.signal?.aborted) {
        throw createAbortError("Editing Agent aborted.");
      }
      const detHandle = await params.fallback.createTask({
        projectId: params.brief.projectId,
        workflowRunId: params.workflowRunId,
        agentRole: "EDITING",
        taskType: "EDIT_PLAN",
        payload: { candidateKey: clip.candidateKey },
      });
      const detRes = await params.fallback.executeTask<StructuredEditPlan>({
        handle: detHandle,
        systemPrompt: EDITING_SYSTEM_PROMPT,
        userPrompt,
        jsonSchema: EDIT_PLAN_JSON_SCHEMA,
        context: {
          brief: params.brief,
          candidate: clip,
          captionPlan,
          streamLayout,
          hasWebcam,
          beatTimestampsSec,
          qcFeedback,
        },
        signal: params.signal,
        jobId: params.jobId,
      });
      totalDurationMs += detRes.durationMs;
      if (params.signal?.aborted || detRes.status === "CANCELLED") {
        throw createAbortError("Editing Agent cancelled.");
      }
      if (detRes.status !== "COMPLETED" || !detRes.output) {
        throw new Error(detRes.error ?? "Editing Agent failed to create edit plan.");
      }
      const check = validateStructuredEditPlan(
        detRes.output,
        params.brief.videoDurationSec
      );
      if (!check.valid) {
        throw new Error(
          `Editing Agent generated invalid edit plan: ${check.errors.join("; ")}`
        );
      }
      validatedPlan = check.plan;
      usedProviderId = detRes.providerId;
      usedModel = detRes.model;
    }

    editPlans.set(clip.candidateKey, validatedPlan);
  }

  return {
    editPlans,
    providerId: usedProviderId,
    model: usedModel,
    summary: `Generated ${editPlans.size} validated structured edit plan(s) ready for Quality Control.`,
    durationMs: totalDurationMs,
  };
}
