import type { AgentRole, AgentTaskStatus, CaptionTheme, CropMode } from "@prisma/client";
import type { TimelineSegment } from "@/lib/analysis/chunker";
import type {
  AspectRatio,
  CreativeSuggestion,
  RenderSettings,
  SocialCaptionsBundle,
} from "@/lib/validation/clip";

export type AgentProviderId =
  | "antigravity-sdk"
  | "local-ollama"
  | "deterministic"
  | "gemini";

export type AgentTaskType =
  | "DIRECTOR_PLAN"
  | "VIDEO_ANALYSIS"
  | "CLIP_SELECTION"
  | "CAPTION_PLAN"
  | "EDIT_PLAN"
  | "QUALITY_CONTROL";

export interface AgentProviderHealth {
  id: AgentProviderId;
  label: string;
  available: boolean;
  requiresApiKey: boolean;
  mode: "local-sdk" | "local-llm" | "deterministic" | "cloud-api";
  model: string | null;
  reason: string;
  setupHint?: string;
}

export interface AgentRuntimeSummary {
  configuredPreference: string;
  activeProviderId: AgentProviderId;
  activeProviderLabel: string;
  fallbackReason?: string | null;
  providers: AgentProviderHealth[];
  checkedAt: string;
}

export interface AgentTaskCreateInput {
  projectId: string;
  workflowRunId: string;
  agentRole: AgentRole;
  taskType: AgentTaskType;
  payload: Record<string, unknown>;
}

export interface AgentTaskHandle {
  taskId: string;
  providerId: AgentProviderId;
  agentRole: AgentRole;
  taskType: AgentTaskType;
  createdAt: string;
}

export interface AgentTaskExecutionInput {
  handle: AgentTaskHandle;
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
  context: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  jobId?: string;
}

export interface AgentTaskExecutionResult<T = unknown> {
  taskId: string;
  providerId: AgentProviderId;
  model: string;
  status: "COMPLETED" | "FAILED" | "CANCELLED";
  output?: T;
  summary: string;
  error?: string;
  durationMs: number;
}

export interface AgentTaskStatusSnapshot {
  taskId: string;
  providerId: AgentProviderId;
  status: AgentTaskStatus;
  progress: number;
  message?: string;
  updatedAt: string;
}

export interface AgentProvider {
  readonly id: AgentProviderId;
  readonly label: string;
  readonly modelName: string;
  checkAvailability(): Promise<AgentProviderHealth>;
  createTask(input: AgentTaskCreateInput): Promise<AgentTaskHandle>;
  executeTask<T = unknown>(
    input: AgentTaskExecutionInput
  ): Promise<AgentTaskExecutionResult<T>>;
  getTaskStatus(handle: AgentTaskHandle): Promise<AgentTaskStatusSnapshot>;
  cancelTask(handle: AgentTaskHandle): Promise<void>;
}

export interface ProjectEditingBrief {
  projectId: string;
  projectTitle: string;
  editingInstructions: string;
  targetPlatform: string;
  outputAspectRatio: AspectRatio;
  editingStyle: string;
  defaultCaptionTheme: CaptionTheme;
  desiredClipCount: number;
  videoDurationSec: number;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  transcriptionLanguage?: string | null;
}

export interface DirectorPlan {
  strategySummary: string;
  targetPlatform: string;
  outputAspectRatio: AspectRatio;
  editingStyle: string;
  defaultCaptionTheme: CaptionTheme;
  desiredClipCount: number;
  minClipSec: number;
  maxClipSec: number;
  requiresHumanApproval: boolean;
  focusKeywords: string[];
  agentSteps: Array<{
    agentRole: AgentRole;
    objective: string;
    dependsOn: AgentRole[];
  }>;
}

export interface VideoAnalysisProposal {
  title: string;
  description: string;
  startSec: number;
  endSec: number;
  selectionReason: string;
  confidenceScore: number;
  score: number;
  tags: string[];
  suggestedAspectRatio: AspectRatio;
  suggestedCropMode: "AUTO" | "CENTER" | "LEFT" | "RIGHT";
}

export interface SelectedClipRecommendation extends VideoAnalysisProposal {
  candidateKey: string;
  rank: number;
  transcriptExcerpt: string;
  selectionNotes: string;
}

export interface CaptionCuePlan {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface CaptionPlanOutput {
  candidateKey: string;
  captionTheme: CaptionTheme;
  captionPosition: "bottom" | "center" | "top";
  captionPrimaryColor: string;
  captionHighlightColor: string;
  emphasisWords: string[];
  cues: CaptionCuePlan[];
}

export interface StructuredEditPlan {
  clipId: string;
  titleText: string;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  cropMode: CropMode;
  customCropX?: number | null;
  customCropY?: number | null;
  customCropWidth?: number | null;
  customCropHeight?: number | null;
  captionStyle: CaptionTheme;
  captionPosition: "bottom" | "center" | "top";
  captionPrimaryColor: string;
  captionHighlightColor: string;
  emphasisWords: string[];
  normalizeAudio: boolean;
  transitionIn: "none" | "fade";
  transitionOut: "none" | "fade";
  transitionDurationSec: number;
  targetPlatform: string;
  renderSettings: RenderSettings;
  creativeSuggestions?: CreativeSuggestion[];
  socialCaptions?: SocialCaptionsBundle | null;
}

export interface QcCheckItem {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  fixable: boolean;
  field?: string;
}

export interface QcReport {
  phase: "pre-render" | "post-render";
  passed: boolean;
  fixable: boolean;
  checkedAt: string;
  issues: QcCheckItem[];
  summary: string;
  metadata?: {
    width?: number;
    height?: number;
    durationSec?: number;
    fileSizeBytes?: number;
    hasVideo?: boolean;
    hasAudio?: boolean;
  };
}

export interface SpecialistTranscriptContext {
  brief: ProjectEditingBrief;
  segments: TimelineSegment[];
}
