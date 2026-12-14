import { calculateOverlapRatio } from "@/lib/analysis/validator";
import { createAbortError } from "@/lib/process-registry";
import { DeterministicStudioAgentProvider } from "../providers/deterministic-provider";
import { clipSelectionOutputSchema, wrapUntrustedContent } from "../schemas";
import type {
  AgentProvider,
  ProjectEditingBrief,
  SelectedClipRecommendation,
} from "../types";
import type { GroundedVideoAnalysisCandidate } from "./video-analysis-agent";

const CLIP_SELECTION_SYSTEM_PROMPT = `You are the Clip Selection Agent for ClipForge AI Clip Studio.
Your responsibilities:
- Rank candidate clips by viewer retention, hook clarity, and alignment with user editing instructions.
- Avoid duplicate/repetitive selections and moments that start mid-thought without standalone context.
- Select up to desiredClipCount clips best suited for the target platform.`;

const CLIP_SELECTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    selected: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          rank: { type: "integer" },
          confidenceScore: { type: "number" },
          selectionNotes: { type: "string" },
        },
        required: ["index", "rank", "confidenceScore", "selectionNotes"],
      },
    },
  },
  required: ["selected"],
};

export async function runClipSelectionAgent(params: {
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  workflowRunId: string;
  brief: ProjectEditingBrief;
  candidates: GroundedVideoAnalysisCandidate[];
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  selected: SelectedClipRecommendation[];
  providerId: string;
  model: string;
  summary: string;
  durationMs: number;
}> {
  if (params.signal?.aborted) {
    throw createAbortError("Clip Selection aborted.");
  }
  if (params.candidates.length === 0) {
    return {
      selected: [],
      providerId: params.provider.id,
      model: params.provider.modelName,
      summary: "No candidate clips available to select.",
      durationMs: 0,
    };
  }

  const handle = await params.provider.createTask({
    projectId: params.brief.projectId,
    workflowRunId: params.workflowRunId,
    agentRole: "CLIP_SELECTION",
    taskType: "CLIP_SELECTION",
    payload: { candidateCount: params.candidates.length },
  });

  const candidateListText = params.candidates
    .map(
      (c, i) =>
        `[${i}] (${c.startSec.toFixed(1)}s-${c.endSec.toFixed(1)}s, score=${c.score}) "${c.title}" — ${c.transcriptExcerpt.slice(0, 220)}`
    )
    .join("\n");

  const userPrompt = [
    `Target Platform: ${params.brief.targetPlatform} (${params.brief.outputAspectRatio})`,
    `Desired Clip Count: ${params.brief.desiredClipCount}`,
    `Editing Instructions:\n${wrapUntrustedContent("EDITING_INSTRUCTIONS", params.brief.editingInstructions || "Select strongest standalone highlights.")}`,
    `Candidates:\n${wrapUntrustedContent("CANDIDATES", candidateListText)}`,
  ].join("\n\n");

  let selectionItems: Array<{
    index: number;
    rank: number;
    confidenceScore: number;
    selectionNotes: string;
  }> = [];
  let usedProviderId: string = params.provider.id;
  let usedModel: string = params.provider.modelName;
  let summary = "";
  let durationMs = 0;

  if (params.provider.id !== "deterministic") {
    const execRes = await params.provider.executeTask({
      handle,
      systemPrompt: CLIP_SELECTION_SYSTEM_PROMPT,
      userPrompt,
      jsonSchema: CLIP_SELECTION_JSON_SCHEMA,
      context: { brief: params.brief, candidates: params.candidates },
      signal: params.signal,
      jobId: params.jobId,
    });
    durationMs = execRes.durationMs;
    if (params.signal?.aborted || execRes.status === "CANCELLED") {
      throw createAbortError("Clip Selection cancelled.");
    }
    if (execRes.status === "COMPLETED" && execRes.output) {
      const parsed = clipSelectionOutputSchema.safeParse(execRes.output);
      if (parsed.success) {
        selectionItems = parsed.data.selected.filter(
          (item) => item.index >= 0 && item.index < params.candidates.length
        );
        usedProviderId = execRes.providerId;
        usedModel = execRes.model;
        summary = execRes.summary;
      }
    }
  }

  if (selectionItems.length === 0) {
    if (params.signal?.aborted) {
      throw createAbortError("Clip Selection aborted.");
    }
    const detHandle = await params.fallback.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "CLIP_SELECTION",
      taskType: "CLIP_SELECTION",
      payload: {},
    });
    const detRes = await params.fallback.executeTask<{
      selected: Array<{
        index: number;
        rank: number;
        confidenceScore: number;
        selectionNotes: string;
      }>;
    }>({
      handle: detHandle,
      systemPrompt: CLIP_SELECTION_SYSTEM_PROMPT,
      userPrompt,
      jsonSchema: CLIP_SELECTION_JSON_SCHEMA,
      context: { brief: params.brief, candidates: params.candidates },
      signal: params.signal,
      jobId: params.jobId,
    });
    if (params.signal?.aborted || detRes.status === "CANCELLED") {
      throw createAbortError("Clip Selection cancelled.");
    }
    selectionItems = detRes.output?.selected ?? [];
    usedProviderId = detRes.providerId;
    usedModel = detRes.model;
    summary = detRes.summary;
    durationMs += detRes.durationMs;
  }

  // Deduplicate selected indices and enforce non-overlapping diversity
  const chosen: SelectedClipRecommendation[] = [];
  const seenIdx = new Set<number>();

  for (const item of selectionItems.sort((a, b) => a.rank - b.rank)) {
    if (chosen.length >= params.brief.desiredClipCount) break;
    if (seenIdx.has(item.index)) continue;
    const cand = params.candidates[item.index];
    if (!cand) continue;

    const tooMuchOverlap = chosen.some(
      (existing) => calculateOverlapRatio(cand, existing) > 0.45
    );
    if (tooMuchOverlap) continue;

    seenIdx.add(item.index);
    chosen.push({
      ...cand,
      candidateKey: `clip_${String(chosen.length + 1).padStart(3, "0")}`,
      rank: chosen.length + 1,
      confidenceScore: Number(
        Math.min(1, Math.max(0.1, item.confidenceScore)).toFixed(2)
      ),
      selectionNotes: item.selectionNotes,
    });
  }

  return {
    selected: chosen,
    providerId: usedProviderId,
    model: usedModel,
    summary:
      summary || `Selected ${chosen.length} ranked clips for ${params.brief.targetPlatform}.`,
    durationMs,
  };
}
