import fs from "node:fs";
import path from "node:path";
import type { APIRequestContext } from "@playwright/test";

export interface AgentProviderStatusDto {
  id: string;
  label?: string;
  available: boolean;
  reason?: string;
}

export interface HealthResponse {
  status: string;
  db: string;
  queue?: string;
  redis?: string;
  workerAlive: boolean;
  storageDriver: string;
  transcriptProvider: string;
  transcriptRuntime?: {
    provider?: string;
    available?: boolean;
    reason?: string;
  };
  aiProvider: string;
  maxUploadSizeMb: number;
  maxVideoDurationSec: number;
  warnings?: string[];
  agentRuntime?: {
    activeProviderId: string;
    activeProviderLabel?: string;
    providers: AgentProviderStatusDto[];
  };
  timestamp: string;
}

export interface SourceVideoDto {
  id: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  storageKey: string;
  storageProvider: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  playbackUrl: string | null;
  thumbnailUrl: string | null;
}

export interface ProcessingJobDto {
  id: string;
  projectId: string;
  type: string;
  status: string;
  uiStatusLabel?: string;
  progress: number;
  stageLabel: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  attempts?: number;
  maxAttempts?: number;
  renderOutputId?: string | null;
  clipCandidateId?: string | null;
}

export interface ClipCandidateDto {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  status: string;
  tags: string[];
  thumbnailUrl: string | null;
}

export interface AgentTaskDto {
  id: string;
  taskKey: string;
  agentType: string;
  status: string;
  dependsOnTaskIds: string[];
}

export interface AgentWorkflowRunDto {
  id: string;
  status: string;
  currentStage: string | null;
  tasks: AgentTaskDto[];
}

export interface RenderOutputDto {
  id: string;
  candidateId: string;
  processingJobId: string;
  status: string;
  title: string;
  aspectRatio: string;
  cropMode: string;
  previewUrl: string | null;
  downloadUrl: string | null;
  thumbnailUrl: string | null;
  qcPassed?: boolean | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ProjectSummary {
  id: string;
  title: string;
  description: string | null;
  referenceUrl: string | null;
  editingInstructions: string | null;
  targetPlatform: string;
  outputAspectRatio: string;
  editingStyle: string;
  defaultCaptionTheme: string;
  desiredClipCount: number;
  transcriptionLanguage: string;
  status: string;
  isDemoData: boolean;
  sourceVideo: SourceVideoDto | null;
}

export interface TranscriptSegmentDto {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface ProjectDetailResponse {
  project: ProjectSummary;
  transcriptSegments: TranscriptSegmentDto[];
  candidates: ClipCandidateDto[];
  renders: RenderOutputDto[];
  latestWorkflowRun: AgentWorkflowRunDto | null;
  jobs: ProcessingJobDto[];
}

export interface SettingsResponse {
  transcriptProvider: string;
  whisperModel: string;
  agentProvider: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  videoEncoder: string;
  defaultExportDir?: string;
  hasGeminiApiKey: boolean;
  hasOpenaiApiKey: boolean;
  geminiApiKeyMasked?: string | null;
  openaiApiKeyMasked?: string | null;
  [key: string]: unknown;
}

export interface WhisperModelDto {
  id: string;
  name?: string;
  downloaded?: boolean;
  sizeBytes?: number;
}

export interface WhisperModelsResponse {
  models: WhisperModelDto[];
}

export interface AgentWorkflowResponse {
  workflowRun: AgentWorkflowRunDto | null;
  job?: ProcessingJobDto | null;
}

export interface RequestTokenOptions {
  desktopToken?: string;
}

export function buildTokenHeaders(
  desktopToken?: string
): Record<string, string> {
  if (!desktopToken) {
    return {};
  }
  return { "X-ClipForge-Desktop-Token": desktopToken };
}

export function normalizeSettingsEnvelope(raw: unknown): SettingsResponse {
  if (raw && typeof raw === "object" && "settings" in raw) {
    const inner = (raw as { settings?: unknown }).settings;
    if (inner && typeof inner === "object") {
      return inner as SettingsResponse;
    }
  }
  return (raw ?? {}) as SettingsResponse;
}

export async function waitForHealth(
  api: APIRequestContext,
  opts: RequestTokenOptions & {
    timeoutMs?: number;
    intervalMs?: number;
    requireWorkerAlive?: boolean;
    allowDegraded?: boolean;
  } = {}
): Promise<HealthResponse> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const intervalMs = opts.intervalMs ?? 250;
  const requireWorkerAlive = opts.requireWorkerAlive ?? true;
  const allowDegraded = opts.allowDegraded ?? false;
  const headers = buildTokenHeaders(opts.desktopToken);

  const deadline = Date.now() + timeoutMs;
  let lastError = "No health response received";

  while (Date.now() < deadline) {
    try {
      const res = await api.get("/api/health", { headers });
      if (res.ok() || (allowDegraded && res.status() === 503)) {
        const body = (await res.json()) as HealthResponse;
        if (
          allowDegraded ||
          (body.db === "connected" && (!requireWorkerAlive || body.workerAlive))
        ) {
          return body;
        }
        lastError = `Health not ready: db=${body.db} workerAlive=${String(body.workerAlive)}`;
      } else {
        lastError = `HTTP ${res.status()}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `waitForHealth timed out after ${timeoutMs}ms (${lastError}).`
  );
}

export interface CreateProjectInput {
  title: string;
  description?: string;
  referenceUrl?: string;
  editingInstructions?: string;
  targetPlatform?: "tiktok" | "reels" | "shorts" | "youtube" | "linkedin";
  outputAspectRatio?: "9:16" | "16:9" | "1:1" | "4:5";
  editingStyle?:
    | "dynamic"
    | "viral_reaction"
    | "streamer_split"
    | "subject_spotlight"
    | "clean"
    | "podcast"
    | "educational"
    | "cinematic";
  defaultCaptionTheme?: "CLEAN" | "BOLD" | "WORD_BY_WORD";
  desiredClipCount?: number;
  transcriptionLanguage?: string;
}

export async function createProject(
  api: APIRequestContext,
  input: CreateProjectInput,
  opts: RequestTokenOptions = {}
): Promise<ProjectSummary> {
  const res = await api.post("/api/projects", {
    headers: buildTokenHeaders(opts.desktopToken),
    data: input,
  });

  if (!res.ok()) {
    throw new Error(
      `createProject failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }

  const body = (await res.json()) as { project: ProjectSummary };
  return body.project;
}

export async function getProject(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions = {}
): Promise<ProjectDetailResponse> {
  const res = await api.get(`/api/projects/${projectId}`, {
    headers: buildTokenHeaders(opts.desktopToken),
  });

  if (!res.ok()) {
    throw new Error(
      `getProject(${projectId}) failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }

  return (await res.json()) as ProjectDetailResponse;
}

export async function deleteProject(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions = {}
): Promise<void> {
  const res = await api.delete(`/api/projects/${projectId}`, {
    headers: buildTokenHeaders(opts.desktopToken),
  });

  if (!res.ok() && res.status() !== 404) {
    throw new Error(
      `deleteProject(${projectId}) failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }
}

export async function uploadLocalMedia(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions & {
    videoPath: string;
    subtitlePath?: string;
    ownershipConfirmed?: boolean;
  }
): Promise<{
  project: ProjectSummary;
  sourceVideo: SourceVideoDto;
  job: ProcessingJobDto;
}> {
  const videoExt = path.extname(opts.videoPath).toLowerCase();
  const videoMime =
    videoExt === ".mov"
      ? "video/quicktime"
      : videoExt === ".webm"
        ? "video/webm"
        : videoExt === ".mkv"
          ? "video/x-matroska"
          : "video/mp4";

  const multipart: Record<
    string,
    string | { name: string; mimeType: string; buffer: Buffer }
  > = {
    ownershipConfirmed: String(opts.ownershipConfirmed ?? true),
    video: {
      name: path.basename(opts.videoPath),
      mimeType: videoMime,
      buffer: fs.readFileSync(opts.videoPath),
    },
  };

  if (opts.subtitlePath) {
    const subExt = path.extname(opts.subtitlePath).toLowerCase();
    multipart.subtitle = {
      name: path.basename(opts.subtitlePath),
      mimeType: subExt === ".vtt" ? "text/vtt" : "application/x-subrip",
      buffer: fs.readFileSync(opts.subtitlePath),
    };
  }

  const res = await api.post(`/api/projects/${projectId}/upload`, {
    headers: buildTokenHeaders(opts.desktopToken),
    multipart,
  });

  if (!res.ok()) {
    throw new Error(
      `uploadLocalMedia(${projectId}) failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }

  return (await res.json()) as {
    project: ProjectSummary;
    sourceVideo: SourceVideoDto;
    job: ProcessingJobDto;
  };
}

export async function importLocalPath(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions & {
    filePath: string;
    subtitlePath?: string;
    copyToLibrary?: boolean;
    ownershipConfirmed?: boolean;
  }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = buildTokenHeaders(opts.desktopToken);
  const payload = {
    filePath: opts.filePath,
    subtitlePath: opts.subtitlePath,
    copyToLibrary: opts.copyToLibrary ?? false,
    ownershipConfirmed: opts.ownershipConfirmed ?? true,
  };

  let res = await api.post(`/api/projects/${projectId}/import-local`, {
    headers,
    data: payload,
  });

  const contentType = (res.headers()["content-type"] ?? "").toLowerCase();
  if (
    res.status() === 405 ||
    (res.status() === 404 && !contentType.includes("application/json"))
  ) {
    res = await api.post(`/api/projects/${projectId}/upload`, {
      headers,
      data: {
        ...payload,
        localPath: opts.filePath,
      },
    });
  }

  const rawText = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    body = { rawText };
  }

  return { status: res.status(), body };
}

const TERMINAL_JOB_STATUSES = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);

export async function pollUntilJobTerminal(
  api: APIRequestContext,
  projectId: string,
  jobId?: string,
  opts: RequestTokenOptions & {
    timeoutMs?: number;
    intervalMs?: number;
  } = {}
): Promise<ProcessingJobDto> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 400;
  const headers = buildTokenHeaders(opts.desktopToken);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const res = await api.get(`/api/projects/${projectId}/jobs`, { headers });
    if (res.ok()) {
      const payload = (await res.json()) as { jobs: ProcessingJobDto[] };
      const target = jobId
        ? payload.jobs.find((j) => j.id === jobId)
        : payload.jobs[0];

      if (target && TERMINAL_JOB_STATUSES.has(target.status)) {
        return target;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `pollUntilJobTerminal(${projectId}, ${jobId ?? "latest"}) timed out after ${timeoutMs}ms.`
  );
}

export async function pollAgentsReady(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions & {
    timeoutMs?: number;
    intervalMs?: number;
  } = {}
): Promise<ProjectDetailResponse> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const detail = await getProject(api, projectId, opts);
    if (
      detail.project.status === "READY_FOR_REVIEW" ||
      detail.project.status === "COMPLETE"
    ) {
      return detail;
    }
    if (detail.project.status === "FAILED") {
      throw new Error(
        `Project ${projectId} entered FAILED state while polling for agents ready.`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `pollAgentsReady(${projectId}) timed out after ${timeoutMs}ms.`
  );
}

export async function pollRendersPassed(
  api: APIRequestContext,
  projectId: string,
  opts: RequestTokenOptions & {
    expectedCount?: number;
    timeoutMs?: number;
    intervalMs?: number;
  } = {}
): Promise<RenderOutputDto[]> {
  const expectedCount = opts.expectedCount ?? 1;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const intervalMs = opts.intervalMs ?? 500;
  const headers = buildTokenHeaders(opts.desktopToken);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const res = await api.get(`/api/projects/${projectId}/renders`, { headers });
    if (res.ok()) {
      const payload = (await res.json()) as { renders: RenderOutputDto[] };
      const failed = payload.renders.find((r) => r.status === "FAILED");
      if (failed) {
        throw new Error(
          `Render ${failed.id} failed: ${failed.errorCode ?? ""} ${failed.errorMessage ?? ""}`
        );
      }
      const succeeded = payload.renders.filter((r) => r.status === "SUCCEEDED");
      if (succeeded.length >= expectedCount) {
        return payload.renders;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `pollRendersPassed(${projectId}) timed out after ${timeoutMs}ms.`
  );
}

export async function cancelJob(
  api: APIRequestContext,
  jobId: string,
  opts: RequestTokenOptions = {}
): Promise<ProcessingJobDto> {
  const res = await api.post(`/api/jobs/${jobId}/cancel`, {
    headers: buildTokenHeaders(opts.desktopToken),
  });
  if (!res.ok()) {
    throw new Error(
      `cancelJob(${jobId}) failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }
  const body = (await res.json()) as { job: ProcessingJobDto };
  return body.job;
}

export async function retryJob(
  api: APIRequestContext,
  jobId: string,
  opts: RequestTokenOptions = {}
): Promise<ProcessingJobDto> {
  const res = await api.post(`/api/jobs/${jobId}/retry`, {
    headers: buildTokenHeaders(opts.desktopToken),
  });
  if (!res.ok()) {
    throw new Error(
      `retryJob(${jobId}) failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }
  const body = (await res.json()) as { job: ProcessingJobDto };
  return body.job;
}

export async function getSettings(
  api: APIRequestContext,
  opts: RequestTokenOptions = {}
): Promise<SettingsResponse> {
  const res = await api.get("/api/settings", {
    headers: buildTokenHeaders(opts.desktopToken),
  });
  if (!res.ok()) {
    throw new Error(
      `getSettings failed with HTTP ${res.status()}: ${await res.text()}`
    );
  }
  const raw = (await res.json()) as unknown;
  return normalizeSettingsEnvelope(raw);
}

export async function patchSettings(
  api: APIRequestContext,
  patch: Record<string, unknown>,
  opts: RequestTokenOptions = {}
): Promise<{ status: number; body: SettingsResponse & { error?: string } }> {
  const res = await api.patch("/api/settings", {
    headers: buildTokenHeaders(opts.desktopToken),
    data: patch,
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: text };
  }
  return {
    status: res.status(),
    body: normalizeSettingsEnvelope(parsed) as SettingsResponse & {
      error?: string;
    },
  };
}
