import type { JobType } from "@prisma/client";

export const ANALYSIS_POOL_CONCURRENCY = 2;
export const RENDER_POOL_CONCURRENCY = 1;

export const ANALYSIS_BACKOFF_BASE_MS = 2000;
export const RENDER_BACKOFF_BASE_MS = 3000;

export const ANALYSIS_JOB_TYPES: readonly JobType[] = [
  "IMPORT_MEDIA_URL",
  "EXTRACT_AND_TRANSCRIBE",
  "ANALYZE_CLIPS",
  "RUN_AGENT_PIPELINE",
] as const;

export const RENDER_JOB_TYPES: readonly JobType[] = ["RENDER_CLIP"] as const;

export interface ExtractAndTranscribeJobData {
  processingJobId: string;
  projectId: string;
}

export interface AnalyzeClipsJobData {
  processingJobId: string;
  projectId: string;
}

export interface RunAgentPipelineJobData {
  processingJobId: string;
  projectId: string;
  workflowRunId: string;
  editingInstructionsOverride?: string;
}

export interface ImportMediaUrlJobData {
  processingJobId: string;
  projectId: string;
  sourceUrl: string;
}

export interface RenderClipJobData {
  processingJobId: string;
  projectId: string;
  candidateId: string;
  clipEditId: string;
  renderOutputId: string;
}

export interface JobExecutionContext {
  signal: AbortSignal;
  updateProgress: (progress: number, stageLabel?: string) => Promise<void>;
}
