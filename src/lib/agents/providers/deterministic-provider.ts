import { randomUUID } from "crypto";
import type { AgentTaskStatus, CaptionTheme, CropMode } from "@prisma/client";
import { analyzeTranscriptForClips } from "@/lib/analysis/clip-analyzer";
import type { TimelineSegment } from "@/lib/analysis/chunker";
import { HeuristicClipAnalysisProvider } from "@/lib/providers/ai/heuristic-provider";
import {
  applyReferenceStyleToSettings,
  mapEditingStyleToReferenceStyle,
  REFERENCE_STYLE_PROFILES,
} from "@/lib/styles/reference-styles";
import {
  DEFAULT_RENDER_SETTINGS,
  type LayoutMode,
  type StreamLayoutConfig,
} from "@/lib/validation/clip";
import type {
  AgentProvider,
  AgentProviderHealth,
  AgentTaskCreateInput,
  AgentTaskExecutionInput,
  AgentTaskExecutionResult,
  AgentTaskHandle,
  AgentTaskStatusSnapshot,
  CaptionPlanOutput,
  DirectorPlan,
  ProjectEditingBrief,
  SelectedClipRecommendation,
  StructuredEditPlan,
  VideoAnalysisProposal,
} from "../types";

const STOP_WORDS = new Set([
  "about",
  "after",
  "always",
  "because",
  "before",
  "being",
  "between",
  "clips",
  "could",
  "create",
  "editing",
  "every",
  "focus",
  "for",
  "from",
  "have",
  "highlight",
  "highlights",
  "into",
  "keep",
  "make",
  "more",
  "most",
  "only",
  "short",
  "shorts",
  "should",
  "that",
  "their",
  "there",
  "these",
  "they",
  "this",
  "video",
  "what",
  "when",
  "where",
  "which",
  "with",
  "would",
  "your",
]);

export function extractKeywordsFromInstructions(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  return Array.from(new Set(words)).slice(0, 14);
}

export function extractEmphasisWordsFromText(
  text: string,
  instructionsKeywords: string[]
): string[] {
  const emphasis = new Set<string>(instructionsKeywords);
  const powerWords = text.match(
    /\b(never|stop|secret|truth|mistake|always|exact|faster|half|million|thousand|hundred|workflow|clarity|hook|first|key|actually|why)\b/gi
  );
  if (powerWords) {
    for (const w of powerWords) {
      emphasis.add(w.toLowerCase());
    }
  }
  const numbers = text.match(/\b\d+%?\b/g);
  if (numbers) {
    for (const n of numbers) emphasis.add(n.toLowerCase());
  }
  return Array.from(emphasis).slice(0, 15);
}

function resolvePlatformDurationBounds(
  platform: string,
  videoDurationSec: number
): { minClipSec: number; maxClipSec: number } {
  const isVeryShort = videoDurationSec > 0 && videoDurationSec < 45;
  const baseMin = isVeryShort
    ? Math.max(4, Math.min(15, Number((videoDurationSec * 0.35).toFixed(1))))
    : 15;

  switch (platform) {
    case "tiktok":
    case "shorts":
      return { minClipSec: baseMin, maxClipSec: 58 };
    case "reels":
      return { minClipSec: baseMin, maxClipSec: 60 };
    case "linkedin":
      return { minClipSec: baseMin, maxClipSec: 75 };
    case "youtube":
      return { minClipSec: baseMin, maxClipSec: 90 };
    default:
      return { minClipSec: baseMin, maxClipSec: 60 };
  }
}

export class DeterministicStudioAgentProvider implements AgentProvider {
  readonly id = "deterministic" as const;
  readonly label = "ClipForge Local Studio Agents (Deterministic)";
  readonly modelName = "clipforge-studio-engine-v1";

  private readonly taskStates = new Map<string, AgentTaskStatusSnapshot>();
  private readonly cancelledTasks = new Set<string>();

  async checkAvailability(): Promise<AgentProviderHealth> {
    return {
      id: this.id,
      label: this.label,
      available: true,
      requiresApiKey: false,
      mode: "deterministic",
      model: this.modelName,
      reason:
        "Built-in deterministic multi-agent studio engine ready without external API keys.",
    };
  }

  async createTask(input: AgentTaskCreateInput): Promise<AgentTaskHandle> {
    const taskId = `det-${input.agentRole.toLowerCase()}-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.taskStates.set(taskId, {
      taskId,
      providerId: this.id,
      status: "QUEUED",
      progress: 0,
      message: `Queued ${input.agentRole}`,
      updatedAt: now,
    });
    return {
      taskId,
      providerId: this.id,
      agentRole: input.agentRole,
      taskType: input.taskType,
      createdAt: now,
    };
  }

  private setTaskState(
    taskId: string,
    status: AgentTaskStatus,
    progress: number,
    message: string
  ) {
    this.taskStates.set(taskId, {
      taskId,
      providerId: this.id,
      status,
      progress,
      message,
      updatedAt: new Date().toISOString(),
    });
  }

  async executeTask<T = unknown>(
    input: AgentTaskExecutionInput
  ): Promise<AgentTaskExecutionResult<T>> {
    const startedAt = Date.now();
    const { handle, context } = input;

    if (this.cancelledTasks.has(handle.taskId) || input.signal?.aborted) {
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: this.modelName,
        status: "CANCELLED",
        summary: "Cancelled before execution.",
        durationMs: Date.now() - startedAt,
      };
    }

    this.setTaskState(handle.taskId, "WORKING", 25, `Running ${handle.taskType}`);

    try {
      let output: unknown;
      let summary = "";

      switch (handle.taskType) {
        case "DIRECTOR_PLAN": {
          const brief = context.brief as ProjectEditingBrief;
          const keywords = extractKeywordsFromInstructions(
            `${brief.editingInstructions} ${brief.projectTitle}`
          );
          const bounds = resolvePlatformDurationBounds(
            brief.targetPlatform,
            brief.videoDurationSec
          );
          const plan: DirectorPlan = {
            strategySummary: `Target ${brief.targetPlatform.toUpperCase()} (${brief.outputAspectRatio}, ${brief.editingStyle} style, ${brief.defaultCaptionTheme} captions) producing up to ${brief.desiredClipCount} grounded clips${keywords.length > 0 ? ` focused on: ${keywords.slice(0, 5).join(", ")}` : ""}.`,
            targetPlatform: brief.targetPlatform,
            outputAspectRatio: brief.outputAspectRatio,
            editingStyle: brief.editingStyle,
            defaultCaptionTheme: brief.defaultCaptionTheme,
            desiredClipCount: brief.desiredClipCount,
            minClipSec: bounds.minClipSec,
            maxClipSec: bounds.maxClipSec,
            requiresHumanApproval: true,
            focusKeywords: keywords,
            agentSteps: [
              {
                agentRole: "PROJECT_DIRECTOR",
                objective: "Interpret brief & coordinate pipeline",
                dependsOn: [],
              },
              {
                agentRole: "VIDEO_ANALYSIS",
                objective: "Detect transcript highlights and boundaries",
                dependsOn: ["PROJECT_DIRECTOR"],
              },
              {
                agentRole: "CLIP_SELECTION",
                objective: "Rank, filter context-dependent fragments, and deduplicate",
                dependsOn: ["VIDEO_ANALYSIS"],
              },
              {
                agentRole: "CAPTION",
                objective: "Prepare timed captions & emphasis styling",
                dependsOn: ["CLIP_SELECTION"],
              },
              {
                agentRole: "EDITING",
                objective: "Generate validated structured edit plans",
                dependsOn: ["CAPTION"],
              },
              {
                agentRole: "QUALITY_CONTROL",
                objective: "Verify boundaries, assets, captions & output specs",
                dependsOn: ["EDITING"],
              },
            ],
          };
          output = plan;
          summary = plan.strategySummary;
          break;
        }

        case "VIDEO_ANALYSIS": {
          const brief = context.brief as ProjectEditingBrief;
          const segments = context.segments as TimelineSegment[];
          const focusKeywords = (context.focusKeywords as string[] | undefined) ?? [];

          const analysis = await analyzeTranscriptForClips(
            {
              projectId: brief.projectId,
              projectTitle: brief.projectTitle,
              videoDurationSec: brief.videoDurationSec,
              segments,
              targetMinCandidates: brief.desiredClipCount,
              targetMaxCandidates: Math.max(10, brief.desiredClipCount * 2),
            },
            new HeuristicClipAnalysisProvider()
          );

          const proposals: VideoAnalysisProposal[] = analysis.candidates.map((cand) => {
            const lower = cand.transcriptExcerpt.toLowerCase();
            const keywordHits = focusKeywords.filter((kw) => lower.includes(kw));
            const boostedScore = Math.min(
              99,
              cand.score + Math.min(12, keywordHits.length * 4)
            );
            const reasonSuffix =
              keywordHits.length > 0
                ? ` Matches brief focus (${keywordHits.slice(0, 3).join(", ")}).`
                : "";
            return {
              title: cand.title,
              description: `${cand.transcriptExcerpt.slice(0, 140)}${cand.transcriptExcerpt.length > 140 ? "..." : ""}`,
              startSec: cand.startSec,
              endSec: cand.endSec,
              selectionReason: `${cand.selectionReason}${reasonSuffix}`,
              confidenceScore: Number((boostedScore / 100).toFixed(2)),
              score: boostedScore,
              tags: cand.tags,
              suggestedAspectRatio: brief.outputAspectRatio,
              suggestedCropMode: cand.suggestedCropMode,
            };
          });

          output = { candidates: proposals };
          summary = `Identified ${proposals.length} grounded highlight windows across ${segments.length} transcript segments.`;
          break;
        }

        case "CLIP_SELECTION": {
          const candidates = context.candidates as Array<
            VideoAnalysisProposal & { transcriptExcerpt: string }
          >;
          const brief = context.brief as ProjectEditingBrief;
          const keywords = extractKeywordsFromInstructions(brief.editingInstructions);

          const scored = candidates.map((cand, index) => {
            const textLower = `${cand.title} ${cand.transcriptExcerpt}`.toLowerCase();
            const startsDangling = /^(and|but|so|then|however|also|because|it|they|that|he|she)\b/i.test(
              cand.transcriptExcerpt.trim()
            );
            const keywordMatches = keywords.filter((kw) =>
              textLower.includes(kw)
            ).length;

            let adjustedScore = cand.score + keywordMatches * 5;
            if (startsDangling) adjustedScore -= 7;

            return {
              index,
              adjustedScore: Math.max(30, Math.min(99, adjustedScore)),
              startsDangling,
              keywordMatches,
            };
          });

          scored.sort((a, b) => b.adjustedScore - a.adjustedScore);
          const chosen = scored.slice(0, brief.desiredClipCount).map((item, rankIdx) => ({
            index: item.index,
            rank: rankIdx + 1,
            confidenceScore: Number((item.adjustedScore / 100).toFixed(2)),
            selectionNotes: item.startsDangling
              ? "Ranked for highlight value (adjusted slightly for opening transition word)."
              : item.keywordMatches > 0
                ? `High alignment with editing instructions (${item.keywordMatches} brief matches) for ${brief.targetPlatform}.`
                : `Strong standalone moment suited for ${brief.targetPlatform} (${brief.outputAspectRatio}).`,
          }));

          output = { selected: chosen };
          summary = `Selected top ${chosen.length} clips tailored for ${brief.targetPlatform}.`;
          break;
        }

        case "CAPTION_PLAN": {
          const brief = context.brief as ProjectEditingBrief;
          const candidate = context.candidate as SelectedClipRecommendation;
          const keywords = extractKeywordsFromInstructions(brief.editingInstructions);
          const emphasisWords = extractEmphasisWordsFromText(
            candidate.transcriptExcerpt,
            keywords
          );

          const refStyleId = mapEditingStyleToReferenceStyle(brief.editingStyle);
          const refProfile = REFERENCE_STYLE_PROFILES[refStyleId];
          const chosenTheme =
            refStyleId !== "none"
              ? refProfile.defaultCaptionTheme
              : brief.defaultCaptionTheme;

          const isBoldOrWord =
            chosenTheme === "BOLD" || chosenTheme === "WORD_BY_WORD";
          const position =
            refStyleId !== "none"
              ? refProfile.defaultCaptionPosition
              : brief.editingStyle === "podcast"
                ? "bottom"
                : brief.editingStyle === "dynamic" && isBoldOrWord
                  ? "center"
                  : "bottom";

          output = {
            captionTheme: chosenTheme,
            captionPosition: position,
            captionPrimaryColor:
              chosenTheme === "BOLD" && refStyleId === "none" ? "#FFE826" : "#FFFFFF",
            captionHighlightColor: "#FFE826",
            emphasisWords,
          };
          summary = `Configured ${chosenTheme} captions (${position}${refStyleId !== "none" ? `, style=${refProfile.label}` : ""}) with ${emphasisWords.length} emphasis keywords.`;
          break;
        }

        case "EDIT_PLAN": {
          const brief = context.brief as ProjectEditingBrief;
          const candidate = context.candidate as SelectedClipRecommendation;
          const captionPlan = context.captionPlan as CaptionPlanOutput;
          const qcFeedback = context.qcFeedback as string[] | undefined;
          const streamLayout =
            (context.streamLayout as StreamLayoutConfig | null | undefined) ?? null;
          const hasWebcam =
            typeof context.hasWebcam === "boolean"
              ? context.hasWebcam
              : Boolean(streamLayout);
          const beats =
            (context.beatTimestampsSec as number[] | undefined) ?? [];

          let startSec = candidate.startSec;
          let endSec = candidate.endSec;
          if (brief.videoDurationSec > 0 && endSec > brief.videoDurationSec) {
            endSec = Number(brief.videoDurationSec.toFixed(2));
          }
          if (endSec - startSec < 3 && brief.videoDurationSec >= 3) {
            startSec = Math.max(0, Number((endSec - 4).toFixed(2)));
          }

          const useFades =
            brief.editingStyle === "cinematic" ||
            brief.editingInstructions.toLowerCase().includes("fade") ||
            brief.editingInstructions.toLowerCase().includes("smooth");

          const targetRatio =
            candidate.suggestedAspectRatio ?? brief.outputAspectRatio;
          const refStyleId = mapEditingStyleToReferenceStyle(brief.editingStyle);
          const useStreamSplit =
            Boolean(streamLayout) && hasWebcam && targetRatio !== "16:9";
          const useSubjectFocus =
            !useStreamSplit &&
            Boolean(streamLayout) &&
            targetRatio !== "16:9" &&
            (refStyleId === "subject_spotlight" || refStyleId === "viral_reaction_cut");

          const initialLayoutMode: LayoutMode = useStreamSplit
            ? "stream_split"
            : useSubjectFocus
              ? "subject_focus"
              : "single";

          const cropMode: CropMode =
            useStreamSplit || useSubjectFocus
              ? "AUTO"
              : candidate.suggestedCropMode ?? "AUTO";
          const baseCaptionStyle: CaptionTheme =
            captionPlan.captionTheme ?? brief.defaultCaptionTheme;
          const baseCaptionPos = useStreamSplit
            ? "bottom"
            : captionPlan.captionPosition;

          const baseRenderSettings = {
            ...DEFAULT_RENDER_SETTINGS,
            captionPosition: baseCaptionPos,
            captionPrimaryColor: captionPlan.captionPrimaryColor,
            captionHighlightColor: captionPlan.captionHighlightColor,
            emphasisWords: captionPlan.emphasisWords,
            transitionIn: useFades ? ("fade" as const) : ("none" as const),
            transitionOut: useFades ? ("fade" as const) : ("none" as const),
            transitionDurationSec: useFades ? 0.25 : 0,
            layoutMode: initialLayoutMode,
            streamLayout:
              useStreamSplit || useSubjectFocus ? streamLayout : null,
            beatTimestampsSec: beats,
          };

          const styled =
            refStyleId !== "none"
              ? applyReferenceStyleToSettings(
                  baseRenderSettings,
                  refStyleId,
                  hasWebcam
                )
              : {
                  captionTheme: baseCaptionStyle,
                  renderSettings: baseRenderSettings,
                };

          const plan: StructuredEditPlan = {
            clipId: candidate.candidateKey,
            titleText: candidate.title,
            startSec,
            endSec,
            aspectRatio: targetRatio,
            cropMode,
            captionStyle: styled.captionTheme,
            captionPosition: styled.renderSettings.captionPosition,
            captionPrimaryColor: styled.renderSettings.captionPrimaryColor,
            captionHighlightColor: styled.renderSettings.captionHighlightColor,
            emphasisWords: styled.renderSettings.emphasisWords,
            normalizeAudio: true,
            transitionIn: styled.renderSettings.transitionIn,
            transitionOut: styled.renderSettings.transitionOut,
            transitionDurationSec: styled.renderSettings.transitionDurationSec,
            targetPlatform: brief.targetPlatform,
            renderSettings: styled.renderSettings,
          };

          output = plan;
          summary = qcFeedback?.length
            ? `Revised edit plan addressing ${qcFeedback.length} QC note(s).`
            : useStreamSplit
              ? `Built ${plan.aspectRatio} streaming split-screen edit plan (${streamLayout?.webcamSide ?? "left"} webcam top + tracked gameplay bottom, ${plan.captionStyle} captions).`
              : useSubjectFocus
                ? `Built ${plan.aspectRatio} subject-following focus edit plan (${plan.captionStyle} captions, style=${refStyleId}).`
                : `Built ${plan.aspectRatio} edit plan (${plan.captionStyle}, ${plan.cropMode} crop).`;
          break;
        }

        case "QUALITY_CONTROL": {
          output = context.qcReport ?? {
            phase: "pre-render",
            passed: true,
            fixable: false,
            checkedAt: new Date().toISOString(),
            issues: [],
            summary: "Quality control verification passed.",
          };
          summary = "Quality control validation completed.";
          break;
        }
      }

      this.setTaskState(handle.taskId, "COMPLETED", 100, summary);
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: this.modelName,
        status: "COMPLETED",
        output: output as T,
        summary,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Deterministic agent task failed.";
      this.setTaskState(handle.taskId, "FAILED", 100, message);
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: this.modelName,
        status: "FAILED",
        summary: message,
        error: message,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  async getTaskStatus(handle: AgentTaskHandle): Promise<AgentTaskStatusSnapshot> {
    return (
      this.taskStates.get(handle.taskId) ?? {
        taskId: handle.taskId,
        providerId: this.id,
        status: "IDLE",
        progress: 0,
        updatedAt: new Date().toISOString(),
      }
    );
  }

  async cancelTask(handle: AgentTaskHandle): Promise<void> {
    this.cancelledTasks.add(handle.taskId);
    this.setTaskState(handle.taskId, "CANCELLED", 100, "Task cancelled.");
  }
}
