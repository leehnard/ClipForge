import { randomUUID } from "crypto";
import type { AgentTaskStatus } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { getRuntimeSettings } from "@/lib/settings/store";
import type {
  AgentProvider,
  AgentProviderHealth,
  AgentTaskCreateInput,
  AgentTaskExecutionInput,
  AgentTaskExecutionResult,
  AgentTaskHandle,
  AgentTaskStatusSnapshot,
} from "../types";

export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  const clean = trimmed.startsWith("```")
    ? trimmed
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/```$/, "")
        .trim()
    : trimmed;

  try {
    return JSON.parse(clean);
  } catch {
    const start = clean.indexOf("{");
    const end = clean.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(clean.slice(start, end + 1));
    }
    throw new Error("Local Ollama model did not return valid JSON.");
  }
}

export class LocalOllamaAgentProvider implements AgentProvider {
  readonly id = "local-ollama" as const;
  readonly label = "Local Ollama Runtime";

  private readonly taskStates = new Map<string, AgentTaskStatusSnapshot>();
  private readonly controllers = new Map<string, AbortController>();

  get modelName(): string {
    return getEnv().OLLAMA_MODEL;
  }

  async checkAvailability(): Promise<AgentProviderHealth> {
    const settings = await getRuntimeSettings();
    const baseUrl = settings.ollamaBaseUrl.replace(/\/+$/, "");
    const ollamaModel = settings.ollamaModel;
    try {
      const res = await fetch(`${baseUrl}/api/tags`, {
        method: "GET",
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        return {
          id: this.id,
          label: this.label,
          available: false,
          requiresApiKey: false,
          mode: "local-llm",
          model: null,
          reason: `Ollama returned HTTP ${res.status} at ${baseUrl}.`,
          setupHint: `Start Ollama and run \`ollama pull ${ollamaModel}\`.`,
        };
      }

      const data = (await res.json()) as {
        models?: Array<{ name?: string }>;
      };
      const installed = (data.models ?? [])
        .map((m) => m.name)
        .filter((n): n is string => Boolean(n));

      if (installed.length === 0) {
        return {
          id: this.id,
          label: this.label,
          available: false,
          requiresApiKey: false,
          mode: "local-llm",
          model: null,
          reason: `Ollama is running at ${baseUrl}, but 0 local models are pulled.`,
          setupHint: `Run \`ollama pull ${ollamaModel}\` to enable zero-API-key local LLM agents.`,
        };
      }

      const requestedBase = ollamaModel.split(":")[0];
      const matched =
        installed.find((m) => m === ollamaModel) ??
        installed.find((m) => m.startsWith(requestedBase));

      if (!matched) {
        return {
          id: this.id,
          label: this.label,
          available: false,
          requiresApiKey: false,
          mode: "local-llm",
          model: null,
          reason: `Ollama has ${installed.join(", ")}, but configured OLLAMA_MODEL '${ollamaModel}' is not pulled.`,
          setupHint: `Run \`ollama pull ${ollamaModel}\` or update OLLAMA_MODEL in Settings.`,
        };
      }

      return {
        id: this.id,
        label: this.label,
        available: true,
        requiresApiKey: false,
        mode: "local-llm",
        model: matched,
        reason: `Local Ollama server ready with ${matched} (zero API keys required).`,
      };
    } catch (err) {
      return {
        id: this.id,
        label: this.label,
        available: false,
        requiresApiKey: false,
        mode: "local-llm",
        model: null,
        reason:
          err instanceof Error
            ? `Ollama not reachable at ${baseUrl}: ${err.message}`
            : `Ollama not reachable at ${baseUrl}.`,
        setupHint: `Install/start Ollama and run \`ollama pull ${ollamaModel}\`.`,
      };
    }
  }

  async createTask(input: AgentTaskCreateInput): Promise<AgentTaskHandle> {
    const taskId = `ollama-${input.agentRole.toLowerCase()}-${randomUUID().slice(0, 8)}`;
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
    const settings = await getRuntimeSettings();
    const baseUrl = settings.ollamaBaseUrl.replace(/\/+$/, "");
    const ollamaModel = settings.ollamaModel;
    const { handle } = input;

    if (input.signal?.aborted) {
      this.updateState(handle.taskId, "CANCELLED", 100, "Task cancelled.");
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: ollamaModel,
        status: "CANCELLED",
        summary: "Cancelled.",
        error: "Cancelled.",
        durationMs: 0,
      };
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (input.signal) {
      input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    this.controllers.set(handle.taskId, controller);
    const timeout = setTimeout(
      () => controller.abort(),
      input.timeoutMs ?? 60_000
    );

    this.updateState(handle.taskId, "WORKING", 20, `Prompting ${ollamaModel}`);

    try {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: ollamaModel,
          stream: false,
          format: "json",
          messages: [
            {
              role: "system",
              content: `${input.systemPrompt}\n\nRespond ONLY with valid JSON matching this schema:\n${JSON.stringify(input.jsonSchema)}`,
            },
            { role: "user", content: input.userPrompt },
          ],
          options: { temperature: 0.2 },
        }),
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`Ollama returned HTTP ${res.status}: ${txt.slice(0, 200)}`);
      }

      const payload = (await res.json()) as {
        message?: { content?: string };
      };
      const rawText = payload.message?.content ?? "";
      const parsed = extractJsonFromText(rawText) as T;

      this.updateState(handle.taskId, "COMPLETED", 100, "Completed via Ollama");
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: ollamaModel,
        status: "COMPLETED",
        output: parsed,
        summary: `Completed ${handle.taskType} using local ${ollamaModel}.`,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const aborted = controller.signal.aborted;
      const msg = aborted
        ? "Task cancelled or timed out."
        : err instanceof Error
          ? err.message
          : "Ollama task failed.";
      this.updateState(
        handle.taskId,
        aborted ? "CANCELLED" : "FAILED",
        100,
        msg
      );
      return {
        taskId: handle.taskId,
        providerId: this.id,
        model: ollamaModel,
        status: aborted ? "CANCELLED" : "FAILED",
        summary: msg,
        error: msg,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      if (input.signal) {
        input.signal.removeEventListener("abort", onExternalAbort);
      }
      clearTimeout(timeout);
      this.controllers.delete(handle.taskId);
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
    const controller = this.controllers.get(handle.taskId);
    if (controller) {
      controller.abort();
    }
    this.updateState(handle.taskId, "CANCELLED", 100, "Cancelled.");
  }
}
