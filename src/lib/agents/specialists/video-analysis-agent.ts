import { chunkTranscriptSegments, type TimelineSegment } from "@/lib/analysis/chunker";
import { analyzeTranscriptForClips } from "@/lib/analysis/clip-analyzer";
import { validateAndGroundCandidates } from "@/lib/analysis/validator";
import { getEnv } from "@/lib/env";
import { createAbortError, isAbortError } from "@/lib/process-registry";
import { getClipAnalysisProvider } from "@/lib/providers/ai";
import { DeterministicStudioAgentProvider } from "../providers/deterministic-provider";
import { videoAnalysisOutputSchema, wrapUntrustedContent } from "../schemas";
import type {
  AgentProvider,
  DirectorPlan,
  ProjectEditingBrief,
  VideoAnalysisProposal,
} from "../types";

const VIDEO_ANALYSIS_SYSTEM_PROMPT = `You are the Video Analysis Agent for ClipForge AI Clip Studio.
Your responsibilities:
- Analyze chronological transcript segments with exact timestamps.
- Detect important topics, emotional shifts, hooks, and self-contained highlight moments.
- Propose candidate clips strictly grounded within the actual transcript timestamps and video duration.
- NEVER fabricate timestamps or spoken quotes.`;

const VIDEO_ANALYSIS_JSON_SCHEMA = {
  type: "object",
  properties: {
    candidates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          startSec: { type: "number" },
          endSec: { type: "number" },
          selectionReason: { type: "string" },
          confidenceScore: { type: "number" },
          score: { type: "number" },
          tags: { type: "array", items: { type: "string" } },
          suggestedAspectRatio: {
            type: "string",
            enum: ["9:16", "1:1", "4:5", "16:9"],
          },
          suggestedCropMode: {
            type: "string",
            enum: ["AUTO", "CENTER", "LEFT", "RIGHT"],
          },
        },
        required: [
          "title",
          "description",
          "startSec",
          "endSec",
          "selectionReason",
          "confidenceScore",
          "score",
          "tags",
          "suggestedAspectRatio",
          "suggestedCropMode",
        ],
      },
    },
  },
  required: ["candidates"],
};

export interface GroundedVideoAnalysisCandidate extends VideoAnalysisProposal {
  transcriptExcerpt: string;
  durationSec: number;
}

export function buildVideoAnalysisUserPrompt(params: {
  brief: ProjectEditingBrief;
  directorPlan: DirectorPlan;
  segments: TimelineSegment[];
  chunkInfo?: {
    chunkIndex: number;
    totalChunks: number;
    startSec: number;
    endSec: number;
  };
}): string {
  const transcriptLines = params.segments.map((seg) => {
    const spk = seg.speaker ? `[${seg.speaker}] ` : "";
    return `[${seg.startSec.toFixed(2)}s - ${seg.endSec.toFixed(2)}s] ${spk}${seg.text}`;
  });

  const parts = [
    `Video Duration: ${params.brief.videoDurationSec.toFixed(2)}s`,
    `Target Platform: ${params.directorPlan.targetPlatform} (${params.directorPlan.outputAspectRatio})`,
    `Clip Duration Range: ${params.directorPlan.minClipSec}s - ${params.directorPlan.maxClipSec}s`,
    `Focus Keywords: ${params.directorPlan.focusKeywords.join(", ") || "general highlights"}`,
    ...(params.chunkInfo
      ? [
          `Transcript Window: Chunk ${params.chunkInfo.chunkIndex + 1} of ${params.chunkInfo.totalChunks} (${params.chunkInfo.startSec.toFixed(2)}s - ${params.chunkInfo.endSec.toFixed(2)}s)`,
        ]
      : []),
    `Instructions:\n${wrapUntrustedContent("EDITING_INSTRUCTIONS", params.brief.editingInstructions || "Find engaging moments.")}`,
    `Transcript:\n${wrapUntrustedContent("TRANSCRIPT", transcriptLines.join("\n"))}`,
  ];

  return parts.join("\n\n");
}

export async function runVideoAnalysisAgent(params: {
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  workflowRunId: string;
  brief: ProjectEditingBrief;
  directorPlan: DirectorPlan;
  segments: TimelineSegment[];
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  candidates: GroundedVideoAnalysisCandidate[];
  providerId: string;
  model: string;
  summary: string;
  durationMs: number;
}> {
  if (params.signal?.aborted) {
    throw createAbortError("Video Analysis aborted.");
  }
  if (params.segments.length === 0) {
    throw new Error("No transcript segments available for Video Analysis Agent.");
  }

  const handle = await params.provider.createTask({
    projectId: params.brief.projectId,
    workflowRunId: params.workflowRunId,
    agentRole: "VIDEO_ANALYSIS",
    taskType: "VIDEO_ANALYSIS",
    payload: {
      segmentCount: params.segments.length,
      videoDurationSec: params.brief.videoDurationSec,
    },
  });

  const chunks = chunkTranscriptSegments(params.segments, {
    chunkDurationSec: 300,
    overlapSec: 30,
  });

  const fullUserPrompt = buildVideoAnalysisUserPrompt({
    brief: params.brief,
    directorPlan: params.directorPlan,
    segments: params.segments,
  });

  let rawProposals: VideoAnalysisProposal[] = [];
  let usedProviderId: string = params.provider.id;
  let usedModel: string = params.provider.modelName;
  let summary = "";
  let durationMs = 0;

  if (params.provider.id !== "deterministic") {
    const chunkSummaries: string[] = [];
    for (const chunk of chunks) {
      if (params.signal?.aborted) {
        throw createAbortError("Video Analysis aborted.");
      }
      const chunkPrompt = buildVideoAnalysisUserPrompt({
        brief: params.brief,
        directorPlan: params.directorPlan,
        segments: chunk.segments,
        chunkInfo: {
          chunkIndex: chunk.chunkIndex,
          totalChunks: chunks.length,
          startSec: chunk.startSec,
          endSec: chunk.endSec,
        },
      });
      try {
        const execRes = await params.provider.executeTask({
          handle,
          systemPrompt: VIDEO_ANALYSIS_SYSTEM_PROMPT,
          userPrompt: chunkPrompt,
          jsonSchema: VIDEO_ANALYSIS_JSON_SCHEMA,
          context: {
            brief: params.brief,
            segments: chunk.segments,
            focusKeywords: params.directorPlan.focusKeywords,
            chunkIndex: chunk.chunkIndex,
            totalChunks: chunks.length,
          },
          signal: params.signal,
          jobId: params.jobId,
        });
        durationMs += execRes.durationMs;

        if (params.signal?.aborted || execRes.status === "CANCELLED") {
          throw createAbortError("Video Analysis cancelled.");
        }

        if (execRes.status === "COMPLETED" && execRes.output) {
          const parsed = videoAnalysisOutputSchema.safeParse(execRes.output);
          if (parsed.success) {
            rawProposals.push(...parsed.data.candidates);
            usedProviderId = execRes.providerId;
            usedModel = execRes.model;
            if (execRes.summary) {
              chunkSummaries.push(execRes.summary);
            }
          }
        }
      } catch (err) {
        if (isAbortError(err) || params.signal?.aborted) {
          throw err;
        }
        // Ignore single-chunk provider exception; remaining chunks or deterministic fallback will recover
      }
    }
    if (chunkSummaries.length > 0) {
      summary =
        chunks.length === 1
          ? chunkSummaries[0]
          : `Analyzed ${chunks.length} transcript chunks (${rawProposals.length} raw proposals).`;
    }
  }

  if (params.signal?.aborted) {
    throw createAbortError("Video Analysis aborted.");
  }

  // If external provider unavailable/empty or running deterministic mode, run existing ClipAnalysisProvider + Deterministic specialist
  if (rawProposals.length === 0) {
    const env = getEnv();
    if (env.AI_ANALYSIS_PROVIDER !== "heuristic") {
      try {
        const legacyAi = getClipAnalysisProvider();
        const legacyRes = await analyzeTranscriptForClips(
          {
            projectId: params.brief.projectId,
            projectTitle: params.brief.projectTitle,
            videoDurationSec: params.brief.videoDurationSec,
            segments: params.segments,
            targetMinCandidates: params.brief.desiredClipCount,
            targetMaxCandidates: Math.max(12, params.brief.desiredClipCount * 2),
          },
          legacyAi
        );
        rawProposals = legacyRes.candidates.map((c) => ({
          title: c.title,
          description: c.transcriptExcerpt.slice(0, 140),
          startSec: c.startSec,
          endSec: c.endSec,
          selectionReason: c.selectionReason,
          confidenceScore: Number((c.score / 100).toFixed(2)),
          score: c.score,
          tags: c.tags,
          suggestedAspectRatio: params.brief.outputAspectRatio,
          suggestedCropMode: c.suggestedCropMode,
        }));
        usedProviderId = legacyRes.provider;
        usedModel = legacyRes.model;
        summary = `Analyzed ${params.segments.length} transcript segments using ${legacyRes.provider}.`;
      } catch (err) {
        if (isAbortError(err) || params.signal?.aborted) {
          throw err;
        }
        // Fall through cleanly to deterministic local specialist
      }
    }
  }

  if (params.signal?.aborted) {
    throw createAbortError("Video Analysis aborted.");
  }

  if (rawProposals.length === 0) {
    const detHandle = await params.fallback.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "VIDEO_ANALYSIS",
      taskType: "VIDEO_ANALYSIS",
      payload: {},
    });
    const detRes = await params.fallback.executeTask<{
      candidates: VideoAnalysisProposal[];
    }>({
      handle: detHandle,
      systemPrompt: VIDEO_ANALYSIS_SYSTEM_PROMPT,
      userPrompt: fullUserPrompt,
      jsonSchema: VIDEO_ANALYSIS_JSON_SCHEMA,
      context: {
        brief: params.brief,
        segments: params.segments,
        focusKeywords: params.directorPlan.focusKeywords,
      },
      signal: params.signal,
      jobId: params.jobId,
    });
    if (params.signal?.aborted || detRes.status === "CANCELLED") {
      throw createAbortError("Video Analysis cancelled.");
    }
    if (detRes.status !== "COMPLETED" || !detRes.output) {
      throw new Error(detRes.error ?? "Video Analysis Agent failed.");
    }
    rawProposals = detRes.output.candidates;
    usedProviderId = detRes.providerId;
    usedModel = detRes.model;
    summary = detRes.summary;
    durationMs += detRes.durationMs;
  }

  // Strictly ground all timestamps & excerpts against actual persisted TranscriptSegments
  const grounded = validateAndGroundCandidates(
    rawProposals.map((p) => ({
      title: p.title,
      startSec: p.startSec,
      endSec: p.endSec,
      selectionReason: p.selectionReason,
      score: p.score,
      tags: p.tags,
      suggestedCropMode: p.suggestedCropMode,
    })),
    params.segments,
    {
      videoDurationSec: params.brief.videoDurationSec,
      minClipSec: params.directorPlan.minClipSec,
      maxClipSec: params.directorPlan.maxClipSec,
      maxCandidates: Math.max(12, params.brief.desiredClipCount * 2),
      maxOverlapRatio: 0.45,
    }
  );

  // If external LLM returned timestamps that all got rejected by grounding, fall back to deterministic grounding
  if (grounded.length === 0) {
    if (params.signal?.aborted) {
      throw createAbortError("Video Analysis aborted.");
    }
    const detHandle = await params.fallback.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "VIDEO_ANALYSIS",
      taskType: "VIDEO_ANALYSIS",
      payload: {},
    });
    const detRes = await params.fallback.executeTask<{
      candidates: VideoAnalysisProposal[];
    }>({
      handle: detHandle,
      systemPrompt: VIDEO_ANALYSIS_SYSTEM_PROMPT,
      userPrompt: fullUserPrompt,
      jsonSchema: VIDEO_ANALYSIS_JSON_SCHEMA,
      context: {
        brief: params.brief,
        segments: params.segments,
        focusKeywords: params.directorPlan.focusKeywords,
      },
      signal: params.signal,
      jobId: params.jobId,
    });
    if (params.signal?.aborted || detRes.status === "CANCELLED") {
      throw createAbortError("Video Analysis cancelled.");
    }
    const fallbackProposals = detRes.output?.candidates ?? [];
    const fallbackGrounded = validateAndGroundCandidates(
      fallbackProposals.map((p) => ({
        title: p.title,
        startSec: p.startSec,
        endSec: p.endSec,
        selectionReason: p.selectionReason,
        score: p.score,
        tags: p.tags,
        suggestedCropMode: p.suggestedCropMode,
      })),
      params.segments,
      {
        videoDurationSec: params.brief.videoDurationSec,
        minClipSec: params.directorPlan.minClipSec,
        maxClipSec: params.directorPlan.maxClipSec,
        maxCandidates: Math.max(12, params.brief.desiredClipCount * 2),
      }
    );
    const enriched = fallbackGrounded.map((g, i) => ({
      title: g.title,
      description:
        fallbackProposals[i]?.description ?? g.transcriptExcerpt.slice(0, 140),
      startSec: g.startSec,
      endSec: g.endSec,
      durationSec: g.durationSec,
      transcriptExcerpt: g.transcriptExcerpt,
      selectionReason: g.selectionReason,
      confidenceScore: Number((g.score / 100).toFixed(2)),
      score: g.score,
      tags: g.tags,
      suggestedAspectRatio: params.brief.outputAspectRatio,
      suggestedCropMode: g.suggestedCropMode,
    }));
    return {
      candidates: enriched,
      providerId: detRes.providerId,
      model: detRes.model,
      summary: `Grounded ${enriched.length} transcript highlights (timestamp guardrail fallback).`,
      durationMs: durationMs + detRes.durationMs,
    };
  }

  const enriched: GroundedVideoAnalysisCandidate[] = grounded.map((g) => {
    const match = rawProposals.find(
      (r) => Math.abs(r.startSec - g.startSec) < 2.5 && Math.abs(r.endSec - g.endSec) < 2.5
    );
    return {
      title: g.title,
      description:
        match?.description ||
        `${g.transcriptExcerpt.slice(0, 140)}${g.transcriptExcerpt.length > 140 ? "..." : ""}`,
      startSec: g.startSec,
      endSec: g.endSec,
      durationSec: g.durationSec,
      transcriptExcerpt: g.transcriptExcerpt,
      selectionReason: g.selectionReason,
      confidenceScore:
        match?.confidenceScore ?? Number((g.score / 100).toFixed(2)),
      score: g.score,
      tags: g.tags,
      suggestedAspectRatio:
        match?.suggestedAspectRatio ?? params.brief.outputAspectRatio,
      suggestedCropMode: g.suggestedCropMode,
    };
  });

  return {
    candidates: enriched,
    providerId: usedProviderId,
    model: usedModel,
    summary:
      summary ||
      `Analyzed transcript and grounded ${enriched.length} highlight candidates.`,
    durationMs,
  };
}
