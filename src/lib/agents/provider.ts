import { getRuntimeSettings } from "@/lib/settings/store";
import type { AgentProvider, AgentProviderHealth, AgentRuntimeSummary } from "./types";
import { AntigravitySdkBridgeProvider } from "./providers/antigravity-sdk-provider";
import { DeterministicStudioAgentProvider } from "./providers/deterministic-provider";
import { GeminiAgentProvider } from "./providers/gemini-provider";
import { LocalOllamaAgentProvider } from "./providers/local-ollama-provider";

const CACHE_TTL_MS = 15_000;
let cachedSummary: { expiresAt: number; summary: AgentRuntimeSummary } | null = null;

export function resetAgentProviderCache(): void {
  cachedSummary = null;
}

function createAllProviders(): AgentProvider[] {
  return [
    new AntigravitySdkBridgeProvider(),
    new LocalOllamaAgentProvider(),
    new DeterministicStudioAgentProvider(),
    new GeminiAgentProvider(),
  ];
}

export function getAgentProviderById(id: AgentProvider["id"]): AgentProvider {
  switch (id) {
    case "antigravity-sdk":
      return new AntigravitySdkBridgeProvider();
    case "local-ollama":
      return new LocalOllamaAgentProvider();
    case "gemini":
      return new GeminiAgentProvider();
    case "deterministic":
    default:
      return new DeterministicStudioAgentProvider();
  }
}

export async function inspectAllAgentProviders(
  forceRefresh = false
): Promise<AgentRuntimeSummary> {
  if (!forceRefresh && cachedSummary && Date.now() < cachedSummary.expiresAt) {
    return cachedSummary.summary;
  }

  const settings = await getRuntimeSettings();
  const providers = createAllProviders();
  const healthList: AgentProviderHealth[] = await Promise.all(
    providers.map((p) => p.checkAvailability())
  );

  const pref = settings.agentProvider;
  let active = healthList.find((h) => h.id === "deterministic")!;
  let fallbackReason: string | null = null;

  if (pref !== "auto") {
    const explicit = healthList.find((h) => h.id === pref);
    if (explicit && explicit.available) {
      active = explicit;
    } else {
      fallbackReason = `Configured AGENT_PROVIDER="${pref}" is unavailable (${explicit?.reason ?? "unknown reason"}); falling back to ${active.label}.`;
    }
  } else {
    const sdk = healthList.find((h) => h.id === "antigravity-sdk");
    const ollama = healthList.find((h) => h.id === "local-ollama");
    if (sdk?.available) {
      active = sdk;
    } else if (ollama?.available) {
      active = ollama;
    }
  }

  const summary: AgentRuntimeSummary = {
    configuredPreference: pref,
    activeProviderId: active.id,
    activeProviderLabel: active.label,
    fallbackReason,
    providers: healthList,
    checkedAt: new Date().toISOString(),
  };

  cachedSummary = {
    expiresAt: Date.now() + CACHE_TTL_MS,
    summary,
  };
  return summary;
}

export async function resolveActiveAgentProvider(): Promise<{
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  summary: AgentRuntimeSummary;
}> {
  const summary = await inspectAllAgentProviders();
  return {
    provider: getAgentProviderById(summary.activeProviderId),
    fallback: new DeterministicStudioAgentProvider(),
    summary,
  };
}
