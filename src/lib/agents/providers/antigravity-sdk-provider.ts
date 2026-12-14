import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import type { AgentTaskStatus } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { runSpawnedProcess } from "@/lib/ffmpeg/binaries";
import { isAbortError } from "@/lib/process-registry";
import { getDecryptedApiKeys, getRuntimeSettings } from "@/lib/settings/store";
import type {
  AgentProvider,
  AgentProviderHealth,
  AgentTaskCreateInput,
  AgentTaskExecutionInput,
  AgentTaskExecutionResult,
  AgentTaskHandle,
  AgentTaskStatusSnapshot,
} from "../types";

interface BridgeHealthJson {
  available?: boolean;
  sdkInstalled?: boolean;
  backend?: string;
  model?: string | null;
  reason?: string;
  setupHint?: string;
}

interface BridgeExecJson {
  ok?: boolean;
  model?: string;
  output?: unknown;
  error?: string;
}

interface ActiveTaskControl {
  controller: AbortController;
  donePromise: Promise<void>;
}

function resolveBridgeScriptPath(): string {
  const resourceBases: string[] = [];
  const envRes = process.env.CLIPFORGE_RESOURCES_PATH?.trim();
  if (envRes) resourceBases.push(envRes);
  const procRes = (process as { resourcesPath?: string }).resourcesPath?.trim();
  if (procRes && procRes !== envRes) resourceBases.push(procRes);

  for (const base of resourceBases) {
    const candidates = [
      path.join(base, "scripts", "antigravity_bridge.py"),
      path.join(base, "app.asar.unpacked", "scripts", "antigravity_bridge.py"),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
        return candidate;
      }
    }
  }

  const cwdPath = path.resolve(process.cwd(), "scripts", "antigravity_bridge.py");
  if (/app\.asar([\\/])/i.test(cwdPath) && !/app\.asar\.unpacked/i.test(cwdPath)) {
    const unpacked = cwdPath.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
    if (fs.existsSync(/*turbopackIgnore: true*/ unpacked)) {
      return unpacked;
    }
  }
  return cwdPath;
}

export class AntigravitySdkBridgeProvider implements AgentProvider {
  readonly id = "antigravity-sdk" as const;
  readonly label = "Antigravity Python SDK Bridge";

  private readonly taskStates = new Map<string, AgentTaskStatusSnapshot>();
  private readonly activeTasks = new Map<string, ActiveTaskControl>();
  private lastKnownModel = "antigravity-sdk";

  get modelName(): string {
    return this.lastKnownModel;
  }

  private get bridgeScriptPath(): string {
    return resolveBridgeScriptPath();
  }

  private async buildBridgeEnv(): Promise<NodeJS.ProcessEnv> {
    const env = getEnv();
    const [settings, keys] = await Promise.all([
      getRuntimeSettings(),
      getDecryptedApiKeys(),
    ]);
    return {
      ...process.env,
      ANTIGRAVITY_BACKEND: env.ANTIGRAVITY_BACKEND,
      ANTIGRAVITY_LITERT_MODEL_PATH: env.ANTIGRAVITY_LITERT_MODEL_PATH,
      OLLAMA_BASE_URL: settings.ollamaBaseUrl,
      OLLAMA_MODEL: settings.ollamaModel,
      GOOGLE_CLOUD_PROJECT: env.GOOGLE_CLOUD_PROJECT,
      GOOGLE_CLOUD_LOCATION: env.GOOGLE_CLOUD_LOCATION,
      GEMINI_MODEL: env.GEMINI_MODEL,
      GEMINI_API_KEY: keys.geminiApiKey,
    };
  }

  async checkAvailability(options?: {
    signal?: AbortSignal;
  }): Promise<AgentProviderHealth> {
    const env = getEnv();
    const scriptPath = this.bridgeScriptPath;
    try {
      const bridgeEnv = await this.buildBridgeEnv();
      const res = await runSpawnedProcess(
        env.ANTIGRAVITY_PYTHON_PATH,
        [scriptPath, "--check"],
        {
          env: bridgeEnv,
          timeoutMs: 6000,
          signal: options?.signal,
          label: "python-antigravity-check",
        }
      );

      try {
        const parsed = JSON.parse(res.stdout.trim()) as BridgeHealthJson;
        if (parsed.model) {
          this.lastKnownModel = parsed.model;
        }
        return {
          id: this.id,
          label: this.label,
          available: Boolean(parsed.available),
          requiresApiKey: env.ANTIGRAVITY_BACKEND === "gemini",
          mode: "local-sdk",
          model: parsed.model ?? null,
          reason:
            parsed.reason ??
            (res.stderr.trim() || "Unknown Antigravity SDK bridge state."),
          setupHint: parsed.setupHint,
        };
      } catch {
        return {
          id: this.id,
          label: this.label,
          available: false,
          requiresApiKey: env.ANTIGRAVITY_BACKEND === "gemini",
          mode: "local-sdk",
          model: null,
          reason:
            res.stderr.trim() ||
            "Antigravity bridge returned non-JSON diagnostics.",
          setupHint: "Install `pip install google-antigravity`.",
        };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("timed out")) {
        return {
          id: this.id,
          label: this.label,
          available: false,
          requiresApiKey: env.ANTIGRAVITY_BACKEND === "gemini",
          mode: "local-sdk",
          model: null,
          reason: "Antigravity Python SDK bridge health check timed out.",
        };
      }
      return {
        id: this.id,
        label: this.label,
        available: false,
        requiresApiKey: env.ANTIGRAVITY_BACKEND === "gemini",
        mode: "local-sdk",
        model: null,
        reason: `Unable to launch Python runtime '${env.ANTIGRAVITY_PYTHON_PATH}': ${message}`,
        setupHint: "Verify Python 3.11+ and `pip install google-antigravity`.",
      };
    }
  }

  async createTask(input: AgentTaskCreateInput): Promise<AgentTaskHandle> {
    const taskId = `agy-${input.agentRole.toLowerCase()}-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.taskStates.set(taskId, {
      taskId,
      providerId: this.id,
      status: "QUEUED",
      progress: 0,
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

  private updateState(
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
    const env = getEnv();
    const { handle } = input;

    if (input.signal?.aborted) {
      this.updateState(handle.taskId, "CANCELLED", 100, "Task cancelled.");
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: this.lastKnownModel,
        status: "CANCELLED",
        summary: "Cancelled.",
        error: "Cancelled.",
        durationMs: 0,
      };
    }

    this.updateState(
      handle.taskId,
      "WORKING",
      20,
      "Running via Antigravity SDK bridge"
    );

    const payloadJson = JSON.stringify({
      taskType: handle.taskType,
      agentRole: handle.agentRole,
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
      jsonSchema: input.jsonSchema,
    });

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (input.signal) {
      input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.activeTasks.set(handle.taskId, { controller, donePromise });

    try {
      const bridgeEnv = await this.buildBridgeEnv();
      const res = await runSpawnedProcess(
        env.ANTIGRAVITY_PYTHON_PATH,
        [this.bridgeScriptPath, "--execute"],
        {
          env: bridgeEnv,
          stdinInput: payloadJson,
          timeoutMs: input.timeoutMs ?? 90_000,
          signal: controller.signal,
          jobId: input.jobId,
          label: `python-antigravity-${handle.taskType.toLowerCase()}`,
        }
      );

      try {
        const parsed = JSON.parse(res.stdout.trim()) as BridgeExecJson;
        if (res.code === 0 && parsed.ok && parsed.output !== undefined) {
          const usedModel = parsed.model ?? this.lastKnownModel;
          this.lastKnownModel = usedModel;
          this.updateState(handle.taskId, "COMPLETED", 100, "Completed");
          return {
            taskId: handle.taskId,
            providerId: this.id,
            model: usedModel,
            status: "COMPLETED",
            output: parsed.output as T,
            summary: `Completed ${handle.taskType} via Antigravity Python SDK (${usedModel}).`,
            durationMs: Date.now() - startedAt,
          };
        }

        const errMsg =
          parsed.error || res.stderr.trim() || `Bridge exited with code ${res.code}`;
        this.updateState(handle.taskId, "FAILED", 100, errMsg);
        return {
          taskId: handle.taskId,
          providerId: this.id,
          model: this.lastKnownModel,
          status: "FAILED",
          summary: errMsg,
          error: errMsg,
          durationMs: Date.now() - startedAt,
        };
      } catch {
        const errMsg =
          res.stderr.trim() ||
          `Invalid JSON output from Antigravity bridge (exit ${res.code}).`;
        this.updateState(handle.taskId, "FAILED", 100, errMsg);
        return {
          taskId: handle.taskId,
          providerId: this.id,
          model: this.lastKnownModel,
          status: "FAILED",
          summary: errMsg,
          error: errMsg,
          durationMs: Date.now() - startedAt,
        };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isAbortError(err) || controller.signal.aborted || message.includes("timed out")) {
        this.updateState(handle.taskId, "CANCELLED", 100, "Task cancelled.");
        return {
          taskId: handle.taskId,
          providerId: this.id,
          model: this.lastKnownModel,
          status: "CANCELLED",
          summary: "Cancelled or timed out.",
          error: "Cancelled or timed out.",
          durationMs: Date.now() - startedAt,
        };
      }

      this.updateState(handle.taskId, "FAILED", 100, message);
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: this.lastKnownModel,
        status: "FAILED",
        summary: message,
        error: message,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      if (input.signal) {
        input.signal.removeEventListener("abort", onExternalAbort);
      }
      this.activeTasks.delete(handle.taskId);
      resolveDone();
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
    const active = this.activeTasks.get(handle.taskId);
    if (active) {
      active.controller.abort();
      await active.donePromise.catch(() => undefined);
    }
    this.updateState(handle.taskId, "CANCELLED", 100, "Cancelled.");
  }
}
