import type { TimelineSegment } from "@/lib/analysis/chunker";
import { createAbortError } from "@/lib/process-registry";
import { DeterministicStudioAgentProvider } from "../providers/deterministic-provider";
import { captionAgentOutputSchema, wrapUntrustedContent } from "../schemas";
import type {
  AgentProvider,
  CaptionCuePlan,
  CaptionPlanOutput,
  ProjectEditingBrief,
  SelectedClipRecommendation,
} from "../types";

const CAPTION_SYSTEM_PROMPT = `You are the Caption Agent for ClipForge AI Clip Studio.
Your responsibilities:
- Configure caption visual style (CLEAN, BOLD, WORD_BY_WORD), vertical placement, colors, and high-impact emphasis words grounded strictly in the clip's transcript.
- NEVER invent, rewrite, or fabricate spoken dialogue.`;

const CAPTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    captionTheme: { type: "string", enum: ["CLEAN", "BOLD", "WORD_BY_WORD"] },
    captionPosition: { type: "string", enum: ["bottom", "center", "top"] },
    captionPrimaryColor: { type: "string" },
    captionHighlightColor: { type: "string" },
    emphasisWords: { type: "array", items: { type: "string" } },
  },
  required: [
    "captionTheme",
    "captionPosition",
    "captionPrimaryColor",
    "captionHighlightColor",
    "emphasisWords",
  ],
};

export function buildGroundedCaptionCuesForClip(
  segments: TimelineSegment[],
  startSec: number,
  endSec: number
): CaptionCuePlan[] {
  const cues: CaptionCuePlan[] = [];
  const matching = segments
    .filter((s) => s.endSec > startSec && s.startSec < endSec)
    .sort((a, b) => a.startSec - b.startSec);

  for (let i = 0; i < matching.length; i++) {
    const seg = matching[i];
    const clampedStart = Number(Math.max(startSec, seg.startSec).toFixed(2));
    const clampedEnd = Number(Math.min(endSec, seg.endSec).toFixed(2));
    if (clampedEnd - clampedStart < 0.15) continue;
    const text = seg.text.trim();
    if (!text) continue;
    cues.push({
      id: `cue-${i + 1}`,
      startSec: clampedStart,
      endSec: clampedEnd,
      text,
    });
  }
  return cues;
}

export async function runCaptionAgentForClips(params: {
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  workflowRunId: string;
  brief: ProjectEditingBrief;
  clips: SelectedClipRecommendation[];
  segments: TimelineSegment[];
  isPlaceholderTranscript?: boolean;
  isStreamingLayout?: boolean;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  captionPlans: Map<string, CaptionPlanOutput>;
  providerId: string;
  model: string;
  summary: string;
  durationMs: number;
}> {
  if (params.signal?.aborted) {
    throw createAbortError("Caption Agent aborted.");
  }

  const captionPlans = new Map<string, CaptionPlanOutput>();
  let totalDurationMs = 0;
  let usedProviderId: string = params.provider.id;
  let usedModel: string = params.provider.modelName;

  for (const clip of params.clips) {
    if (params.signal?.aborted) {
      throw createAbortError("Caption Agent aborted.");
    }
    const cues = buildGroundedCaptionCuesForClip(
      params.segments,
      clip.startSec,
      clip.endSec
    );

    const handle = await params.provider.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "CAPTION",
      taskType: "CAPTION_PLAN",
      payload: { candidateKey: clip.candidateKey },
    });

    const userPrompt = [
      `Requested Caption Style: ${params.brief.defaultCaptionTheme}`,
      `Editing Style: ${params.brief.editingStyle}`,
      `Instructions: ${wrapUntrustedContent("EDITING_INSTRUCTIONS", params.brief.editingInstructions || "Emphasize key hook words.")}`,
      `Clip Transcript:\n${wrapUntrustedContent("CLIP_TRANSCRIPT", clip.transcriptExcerpt)}`,
    ].join("\n\n");

    let styling: {
      captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD";
      captionPosition: "bottom" | "center" | "top";
      captionPrimaryColor: string;
      captionHighlightColor: string;
      emphasisWords: string[];
    } | null = null;

    if (params.provider.id !== "deterministic") {
      const execRes = await params.provider.executeTask({
        handle,
        systemPrompt: CAPTION_SYSTEM_PROMPT,
        userPrompt,
        jsonSchema: CAPTION_JSON_SCHEMA,
        context: { brief: params.brief, candidate: clip },
        signal: params.signal,
        jobId: params.jobId,
      });
      totalDurationMs += execRes.durationMs;
      if (params.signal?.aborted || execRes.status === "CANCELLED") {
        throw createAbortError("Caption Agent cancelled.");
      }
      if (execRes.status === "COMPLETED" && execRes.output) {
        const parsed = captionAgentOutputSchema.safeParse(execRes.output);
        if (parsed.success) {
          styling = parsed.data;
          usedProviderId = execRes.providerId;
          usedModel = execRes.model;
        }
      }
    }

    if (!styling) {
      if (params.signal?.aborted) {
        throw createAbortError("Caption Agent aborted.");
      }
      const detHandle = await params.fallback.createTask({
        projectId: params.brief.projectId,
        workflowRunId: params.workflowRunId,
        agentRole: "CAPTION",
        taskType: "CAPTION_PLAN",
        payload: { candidateKey: clip.candidateKey },
      });
      const detRes = await params.fallback.executeTask<{
        captionTheme: "CLEAN" | "BOLD" | "WORD_BY_WORD";
        captionPosition: "bottom" | "center" | "top";
        captionPrimaryColor: string;
        captionHighlightColor: string;
        emphasisWords: string[];
      }>({
        handle: detHandle,
        systemPrompt: CAPTION_SYSTEM_PROMPT,
        userPrompt,
        jsonSchema: CAPTION_JSON_SCHEMA,
        context: { brief: params.brief, candidate: clip },
        signal: params.signal,
        jobId: params.jobId,
      });
      totalDurationMs += detRes.durationMs;
      if (params.signal?.aborted || detRes.status === "CANCELLED") {
        throw createAbortError("Caption Agent cancelled.");
      }
      if (detRes.output) {
        styling = detRes.output;
        usedProviderId = detRes.providerId;
        usedModel = detRes.model;
      }
    }

    // Filter emphasisWords strictly to tokens actually present in the transcript excerpt
    const lowerExcerpt = clip.transcriptExcerpt.toLowerCase();
    const groundedEmphasis = (styling?.emphasisWords ?? []).filter((w) =>
      lowerExcerpt.includes(w.toLowerCase())
    );

    const preferredPosition = params.isStreamingLayout
      ? "bottom"
      : (styling?.captionPosition ?? "bottom");

    captionPlans.set(clip.candidateKey, {
      candidateKey: clip.candidateKey,
      captionTheme: styling?.captionTheme ?? params.brief.defaultCaptionTheme,
      captionPosition: preferredPosition,
      captionPrimaryColor: styling?.captionPrimaryColor ?? "#FFFFFF",
      captionHighlightColor: styling?.captionHighlightColor ?? "#FFE826",
      emphasisWords: groundedEmphasis,
      cues,
    });
  }

  const summary = params.isPlaceholderTranscript
    ? `Prepared placeholder timing windows for ${captionPlans.size} clip(s) (dev-local — no speech ASR configured; configure GEMINI_API_KEY/OPENAI_API_KEY or attach .srt/.vtt for real captions).`
    : `Prepared grounded subtitle timelines & emphasis styling for ${captionPlans.size} clip(s).`;

  return {
    captionPlans,
    providerId: usedProviderId,
    model: usedModel,
    summary,
    durationMs: totalDurationMs,
  };
}
