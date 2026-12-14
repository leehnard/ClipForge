import type {
  AgentRole,
  AgentTask,
  AgentTaskStatus,
  AgentWorkflowRun,
  CandidateStatus,
  CaptionTheme,
  ClipCandidate,
  ClipEdit,
  CropMode,
  JobStatus,
  JobType,
  ProcessingJob,
  Project,
  ProjectStatus,
  RenderOutput,
  SourceVideo,
  TranscriptSegment,
  WorkflowRunStatus,
} from "@prisma/client";
import type { QcReport, StructuredEditPlan } from "@/lib/agents/types";
import {
  extractCreativeSuggestions,
  extractSocialCaptions,
} from "@/lib/candidates/candidate-json";
import {
  DEFAULT_RENDER_SETTINGS,
  renderSettingsSchema,
  streamLayoutConfigSchema,
  type CreativeSuggestion,
  type RenderSettings,
  type SocialCaptionsBundle,
  type StreamLayoutConfig,
} from "@/lib/validation/clip";

export type UiStatusLabel =
  | "Draft"
  | "Uploading"
  | "Transcribing"
  | "Planning"
  | "Finding highlights"
  | "Ready for review"
  | "Waiting for approval"
  | "Rendering"
  | "Complete"
  | "Failed"
  | "Queued"
  | "Cancelled"
  | "Idle"
  | "Working"
  | "Completed";

export const PROJECT_STATUS_LABEL_MAP: Record<ProjectStatus, UiStatusLabel> = {
  DRAFT: "Draft",
  UPLOADING: "Uploading",
  TRANSCRIBING: "Transcribing",
  PLANNING: "Planning",
  ANALYZING: "Finding highlights",
  READY_FOR_REVIEW: "Ready for review",
  WAITING_APPROVAL: "Waiting for approval",
  RENDERING: "Rendering",
  COMPLETE: "Complete",
  FAILED: "Failed",
};

export const AGENT_ROLE_LABEL_MAP: Record<AgentRole, string> = {
  PROJECT_DIRECTOR: "Project Director",
  VIDEO_ANALYSIS: "Video Analysis Agent",
  CLIP_SELECTION: "Clip Selection Agent",
  CAPTION: "Caption Agent",
  EDITING: "Editing Agent",
  QUALITY_CONTROL: "Quality Control Agent",
};

export const AGENT_STATUS_LABEL_MAP: Record<AgentTaskStatus, UiStatusLabel> = {
  IDLE: "Idle",
  QUEUED: "Queued",
  WORKING: "Working",
  WAITING_FOR_APPROVAL: "Waiting for approval",
  COMPLETED: "Completed",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

export function getProjectStatusLabel(status: ProjectStatus): UiStatusLabel {
  return PROJECT_STATUS_LABEL_MAP[status];
}

export function getJobStatusLabel(job: { type: JobType; status: JobStatus }): UiStatusLabel {
  if (job.status === "FAILED") return "Failed";
  if (job.status === "CANCELLED") return "Cancelled";
  if (job.status === "SUCCEEDED") return "Complete";
  if (job.status === "QUEUED" || job.status === "PROCESSING") {
    if (job.type === "IMPORT_MEDIA_URL") return "Uploading";
    if (job.type === "EXTRACT_AND_TRANSCRIBE") return "Transcribing";
    if (job.type === "RUN_AGENT_PIPELINE") return "Planning";
    if (job.type === "ANALYZE_CLIPS") return "Finding highlights";
    if (job.type === "RENDER_CLIP") return "Rendering";
  }
  return "Queued";
}

export function getRenderStatusLabel(status: JobStatus): UiStatusLabel {
  switch (status) {
    case "QUEUED":
    case "PROCESSING":
      return "Rendering";
    case "SUCCEEDED":
      return "Complete";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
  }
}

export interface SerializedSourceVideo {
  id: string;
  projectId: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  storageKey: string;
  storageProvider: string;
  sourceType: string;
  sourceUrl: string | null;
  thumbnailUrl: string | null;
  sha256: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  extractedAudioKey: string | null;
  sidecarSubtitleKey: string | null;
  playbackUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedProcessingJob {
  id: string;
  projectId: string;
  clipCandidateId: string | null;
  renderOutputId: string | null;
  type: JobType;
  status: JobStatus;
  uiStatusLabel: UiStatusLabel;
  idempotencyKey: string;
  progress: number;
  stageLabel: string;
  attempts: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedTranscriptSegment {
  id: string;
  projectId: string;
  segmentIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  speaker: string | null;
  confidence: number | null;
  wordsJson: unknown;
  provider: string;
}

export interface CaptionCueOverride {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SerializedClipEdit {
  id: string;
  candidateId: string;
  startSec: number;
  endSec: number;
  titleText: string;
  captionSegments: CaptionCueOverride[];
  captionTheme: CaptionTheme;
  cropMode: CropMode;
  customCropX: number | null;
  customCropY: number | null;
  customCropWidth: number | null;
  customCropHeight: number | null;
  aspectRatio: string;
  normalizeAudio: boolean;
  renderSettings: RenderSettings;
  updatedAt: string;
}

export interface SerializedClipCandidate {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptExcerpt: string;
  selectionReason: string;
  score: number;
  confidenceScore: number | null;
  rank: number | null;
  tags: string[];
  status: CandidateStatus;
  suggestedAspectRatio: string;
  suggestedCropMode: CropMode;
  suggestedStreamLayout: StreamLayoutConfig | null;
  thumbnailUrl: string | null;
  editPlan: StructuredEditPlan | null;
  creativeSuggestions: CreativeSuggestion[];
  socialCaptions: SocialCaptionsBundle | null;
  qcStatus: string | null;
  qcReport: QcReport | null;
  approvedAt: string | null;
  aiProvider: string;
  aiModel: string | null;
  isRecommendation: boolean;
  edit: SerializedClipEdit | null;
  latestRenderStatus: JobStatus | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedRenderOutput {
  id: string;
  projectId: string;
  projectTitle?: string;
  candidateId: string;
  candidateTitle?: string;
  title: string | null;
  aspectRatio: string;
  clipEditId: string;
  processingJobId: string;
  status: JobStatus;
  uiStatusLabel: UiStatusLabel;
  progress: number;
  storageKey: string | null;
  thumbnailUrl: string | null;
  fileSizeBytes: number | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  captionTheme: CaptionTheme;
  cropMode: CropMode;
  normalizeAudio: boolean;
  qcStatus: string | null;
  qcReport: QcReport | null;
  errorCode: string | null;
  errorMessage: string | null;
  renderDurationMs: number | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedAgentTask {
  id: string;
  projectId: string;
  projectTitle?: string;
  workflowRunId: string;
  agentRole: AgentRole;
  agentName: string;
  taskType: string;
  status: AgentTaskStatus;
  uiStatusLabel: UiStatusLabel;
  dependsOnTaskIds: string[];
  processingJobId: string | null;
  providerName: string | null;
  progress: number;
  summary: string | null;
  latestActivity: string | null;
  outputJson: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedAgentWorkflowRun {
  id: string;
  projectId: string;
  status: WorkflowRunStatus;
  providerName: string;
  providerMode: string;
  editingInstructions: string | null;
  planJson: unknown;
  currentStage: string;
  revisionCount: number;
  maxRevisions: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tasks: SerializedAgentTask[];
}

export interface SerializedProjectSummary {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  referenceUrl: string | null;
  editingInstructions: string | null;
  targetPlatform: string;
  outputAspectRatio: string;
  editingStyle: string;
  defaultCaptionTheme: CaptionTheme;
  desiredClipCount: number;
  transcriptionLanguage: string | null;
  autoRenderApproved: boolean;
  thumbnailUrl: string | null;
  ownershipConfirmed: boolean;
  ownershipConfirmedAt: string | null;
  isDemoData: boolean;
  status: ProjectStatus;
  uiStatusLabel: UiStatusLabel;
  hasSourceVideo: boolean;
  sourceFilename: string | null;
  durationSec: number | null;
  candidateCount: number;
  renderCount: number;
  completedRenderCount: number;
  activeJob: SerializedProcessingJob | null;
  createdAt: string;
  updatedAt: string;
}

export function serializeSourceVideo(
  video: SourceVideo,
  playbackUrl: string | null = null,
  thumbnailUrl: string | null = null
): SerializedSourceVideo {
  return {
    id: video.id,
    projectId: video.projectId,
    originalFilename: video.originalFilename,
    mimeType: video.mimeType,
    fileSizeBytes: Number(video.fileSizeBytes),
    storageKey: video.storageKey,
    storageProvider: video.storageProvider,
    sourceType: video.sourceType,
    sourceUrl: video.sourceUrl,
    thumbnailUrl,
    sha256: video.sha256,
    durationSec: video.durationSec,
    width: video.width,
    height: video.height,
    fps: video.fps,
    videoCodec: video.videoCodec,
    audioCodec: video.audioCodec,
    audioSampleRate: video.audioSampleRate,
    audioChannels: video.audioChannels,
    extractedAudioKey: video.extractedAudioKey,
    sidecarSubtitleKey: video.sidecarSubtitleKey,
    playbackUrl,
    createdAt: video.createdAt.toISOString(),
    updatedAt: video.updatedAt.toISOString(),
  };
}

export function serializeProcessingJob(job: ProcessingJob): SerializedProcessingJob {
  return {
    id: job.id,
    projectId: job.projectId,
    clipCandidateId: job.clipCandidateId,
    renderOutputId: job.renderOutputId,
    type: job.type,
    status: job.status,
    uiStatusLabel: getJobStatusLabel(job),
    idempotencyKey: job.idempotencyKey,
    progress: job.progress,
    stageLabel: job.stageLabel,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
    durationMs: job.durationMs,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export function serializeTranscriptSegment(
  seg: TranscriptSegment
): SerializedTranscriptSegment {
  return {
    id: seg.id,
    projectId: seg.projectId,
    segmentIndex: seg.segmentIndex,
    startSec: seg.startSec,
    endSec: seg.endSec,
    text: seg.text,
    speaker: seg.speaker,
    confidence: seg.confidence,
    wordsJson: seg.wordsJson,
    provider: seg.provider,
  };
}

export function parseStringArrayJson(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.filter((item): item is string => typeof item === "string");
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      return [];
    }
  }
  return [];
}

export function parseCaptionSegmentsJson(value: unknown): CaptionCueOverride[] {
  if (!Array.isArray(value)) return [];
  const cues: CaptionCueOverride[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (
      item &&
      typeof item === "object" &&
      "startSec" in item &&
      "endSec" in item &&
      "text" in item &&
      typeof item.startSec === "number" &&
      typeof item.endSec === "number" &&
      typeof item.text === "string"
    ) {
      cues.push({
        id:
          "id" in item && typeof item.id === "string" ? item.id : `cue-${i + 1}`,
        startSec: item.startSec,
        endSec: item.endSec,
        text: item.text,
      });
    }
  }
  return cues;
}

export function parseRenderSettingsJson(value: unknown): RenderSettings {
  if (!value || typeof value !== "object") {
    return { ...DEFAULT_RENDER_SETTINGS };
  }
  const parsed = renderSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...DEFAULT_RENDER_SETTINGS };
}

export function serializeClipEdit(edit: ClipEdit): SerializedClipEdit {
  return {
    id: edit.id,
    candidateId: edit.candidateId,
    startSec: edit.startSec,
    endSec: edit.endSec,
    titleText: edit.titleText,
    captionSegments: parseCaptionSegmentsJson(edit.captionSegmentsJson),
    captionTheme: edit.captionTheme,
    cropMode: edit.cropMode,
    customCropX: edit.customCropX,
    customCropY: edit.customCropY,
    customCropWidth: edit.customCropWidth,
    customCropHeight: edit.customCropHeight,
    aspectRatio: edit.aspectRatio,
    normalizeAudio: edit.normalizeAudio,
    renderSettings: parseRenderSettingsJson(edit.renderSettingsJson),
    updatedAt: edit.updatedAt.toISOString(),
  };
}

export function serializeClipCandidate(
  candidate: ClipCandidate & {
    edit?: ClipEdit | null;
    renderOutputs?: Array<{ status: JobStatus }>;
  },
  thumbnailUrl: string | null = null
): SerializedClipCandidate {
  return {
    id: candidate.id,
    projectId: candidate.projectId,
    title: candidate.title,
    description: candidate.description,
    startSec: candidate.startSec,
    endSec: candidate.endSec,
    durationSec: candidate.durationSec,
    transcriptExcerpt: candidate.transcriptExcerpt,
    selectionReason: candidate.selectionReason,
    score: candidate.score,
    confidenceScore: candidate.confidenceScore,
    rank: candidate.rank,
    tags: parseStringArrayJson(candidate.tags),
    status: candidate.status,
    suggestedAspectRatio: candidate.suggestedAspectRatio,
    suggestedCropMode: candidate.suggestedCropMode,
    suggestedStreamLayout: (() => {
      if (!candidate.suggestedCropJson) return null;
      const parsed = streamLayoutConfigSchema.safeParse(candidate.suggestedCropJson);
      return parsed.success ? parsed.data : null;
    })(),
    thumbnailUrl,
    editPlan: (candidate.editPlanJson as StructuredEditPlan | null) ?? null,
    creativeSuggestions: extractCreativeSuggestions(candidate.editPlanJson),
    socialCaptions: extractSocialCaptions(candidate.editPlanJson),
    qcStatus: candidate.qcStatus,
    qcReport: (candidate.qcNotesJson as QcReport | null) ?? null,
    approvedAt: candidate.approvedAt ? candidate.approvedAt.toISOString() : null,
    aiProvider: candidate.aiProvider,
    aiModel: candidate.aiModel,
    isRecommendation: candidate.isRecommendation,
    edit: candidate.edit ? serializeClipEdit(candidate.edit) : null,
    latestRenderStatus: candidate.renderOutputs?.[0]?.status ?? null,
    createdAt: candidate.createdAt.toISOString(),
    updatedAt: candidate.updatedAt.toISOString(),
  };
}

export function serializeRenderOutput(
  render: RenderOutput & {
    processingJob?: { progress: number } | null;
    candidate?: { title: string } | null;
    project?: { title: string } | null;
  },
  urls: {
    previewUrl: string | null;
    downloadUrl: string | null;
    thumbnailUrl?: string | null;
  } = {
    previewUrl: null,
    downloadUrl: null,
    thumbnailUrl: null,
  }
): SerializedRenderOutput {
  return {
    id: render.id,
    projectId: render.projectId,
    projectTitle: render.project?.title,
    candidateId: render.candidateId,
    candidateTitle: render.title ?? render.candidate?.title,
    title: render.title ?? render.candidate?.title ?? null,
    aspectRatio: render.aspectRatio,
    clipEditId: render.clipEditId,
    processingJobId: render.processingJobId,
    status: render.status,
    uiStatusLabel: getRenderStatusLabel(render.status),
    progress:
      render.status === "SUCCEEDED"
        ? 100
        : (render.processingJob?.progress ?? 0),
    storageKey: render.storageKey,
    thumbnailUrl: urls.thumbnailUrl ?? null,
    fileSizeBytes:
      render.fileSizeBytes !== null ? Number(render.fileSizeBytes) : null,
    durationSec: render.durationSec,
    width: render.width,
    height: render.height,
    videoCodec: render.videoCodec,
    audioCodec: render.audioCodec,
    captionTheme: render.captionTheme,
    cropMode: render.cropMode,
    normalizeAudio: render.normalizeAudio,
    qcStatus: render.qcStatus,
    qcReport: (render.qcReportJson as QcReport | null) ?? null,
    errorCode: render.errorCode,
    errorMessage: render.errorMessage,
    renderDurationMs: render.renderDurationMs,
    previewUrl: urls.previewUrl,
    downloadUrl: urls.downloadUrl,
    createdAt: render.createdAt.toISOString(),
    updatedAt: render.updatedAt.toISOString(),
  };
}

export function serializeAgentTask(
  task: AgentTask & { project?: { title: string } | null }
): SerializedAgentTask {
  return {
    id: task.id,
    projectId: task.projectId,
    projectTitle: task.project?.title,
    workflowRunId: task.workflowRunId,
    agentRole: task.agentRole,
    agentName: AGENT_ROLE_LABEL_MAP[task.agentRole],
    taskType: task.taskType,
    status: task.status,
    uiStatusLabel: AGENT_STATUS_LABEL_MAP[task.status],
    dependsOnTaskIds: parseStringArrayJson(task.dependsOnTaskIds),
    processingJobId: task.processingJobId,
    providerName: task.providerName,
    progress: task.progress,
    summary: task.summary,
    latestActivity: task.latestActivity,
    outputJson: task.outputJson,
    errorCode: task.errorCode,
    errorMessage: task.errorMessage,
    attempts: task.attempts,
    maxAttempts: task.maxAttempts,
    startedAt: task.startedAt ? task.startedAt.toISOString() : null,
    completedAt: task.completedAt ? task.completedAt.toISOString() : null,
    durationMs: task.durationMs,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

export function serializeAgentWorkflowRun(
  run: AgentWorkflowRun & { tasks?: AgentTask[] }
): SerializedAgentWorkflowRun {
  return {
    id: run.id,
    projectId: run.projectId,
    status: run.status,
    providerName: run.providerName,
    providerMode: run.providerMode,
    editingInstructions: run.editingInstructions,
    planJson: run.planJson,
    currentStage: run.currentStage,
    revisionCount: run.revisionCount,
    maxRevisions: run.maxRevisions,
    errorMessage: run.errorMessage,
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    tasks: (run.tasks ?? []).map((t) => serializeAgentTask(t)),
  };
}

export function serializeProjectSummary(
  project: Project & {
    sourceVideo?: SourceVideo | null;
    jobs?: ProcessingJob[];
    _count?: { clipCandidates: number; renderOutputs: number };
    renderOutputs?: Array<{ status: JobStatus }>;
  },
  signedThumbnailUrl: string | null = null
): SerializedProjectSummary {
  const activeJob =
    project.jobs?.find(
      (j) => j.status === "PROCESSING" || j.status === "QUEUED"
    ) ??
    project.jobs?.[0] ??
    null;
  const completedRenderCount =
    project.renderOutputs?.filter((r) => r.status === "SUCCEEDED").length ?? 0;

  return {
    id: project.id,
    userId: project.userId,
    title: project.title,
    description: project.description,
    referenceUrl: project.referenceUrl,
    editingInstructions: project.editingInstructions,
    targetPlatform: project.targetPlatform,
    outputAspectRatio: project.outputAspectRatio,
    editingStyle: project.editingStyle,
    defaultCaptionTheme: project.defaultCaptionTheme,
    desiredClipCount: project.desiredClipCount,
    transcriptionLanguage: project.transcriptionLanguage ?? null,
    autoRenderApproved: project.autoRenderApproved,
    thumbnailUrl: signedThumbnailUrl ?? project.thumbnailUrl ?? null,
    ownershipConfirmed: project.ownershipConfirmed,
    ownershipConfirmedAt: project.ownershipConfirmedAt
      ? project.ownershipConfirmedAt.toISOString()
      : null,
    isDemoData: project.isDemoData,
    status: project.status,
    uiStatusLabel: getProjectStatusLabel(project.status),
    hasSourceVideo: Boolean(project.sourceVideo),
    sourceFilename: project.sourceVideo?.originalFilename ?? null,
    durationSec: project.sourceVideo?.durationSec ?? null,
    candidateCount: project._count?.clipCandidates ?? 0,
    renderCount: project._count?.renderOutputs ?? 0,
    completedRenderCount,
    activeJob: activeJob ? serializeProcessingJob(activeJob) : null,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}
