import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectAllAgentProviders,
  resetAgentProviderCache,
} from "@/lib/agents/provider";
import { AntigravitySdkBridgeProvider } from "@/lib/agents/providers/antigravity-sdk-provider";
import { LocalOllamaAgentProvider } from "@/lib/agents/providers/local-ollama-provider";
import { resetEnvCache } from "@/lib/env";

describe("Antigravity SDK & local runtime truthful diagnostics", () => {
  it("never fakes Antigravity SDK or Ollama readiness and falls back cleanly to deterministic provider", async () => {
    resetEnvCache();
    resetAgentProviderCache();

    const sdk = new AntigravitySdkBridgeProvider();
    const sdkHealth = await sdk.checkAvailability();
    assert.equal(sdkHealth.id, "antigravity-sdk");
    assert.equal(typeof sdkHealth.available, "boolean");
    assert.ok(sdkHealth.reason.length > 0);

    const ollama = new LocalOllamaAgentProvider();
    const ollamaHealth = await ollama.checkAvailability();
    assert.equal(ollamaHealth.id, "local-ollama");
    assert.equal(typeof ollamaHealth.available, "boolean");

    const summary = await inspectAllAgentProviders(true);
    assert.equal(summary.providers.length, 4);
    assert.equal(summary.fallbackReason, null);
    const det = summary.providers.find((p) => p.id === "deterministic");
    assert.equal(det?.available, true);
    const gemini = summary.providers.find((p) => p.id === "gemini");
    assert.equal(gemini?.available, false);
  });

  it("surfaces fallbackReason when explicit AGENT_PROVIDER is unavailable", async () => {
    const prev = process.env.AGENT_PROVIDER;
    try {
      process.env.AGENT_PROVIDER = "antigravity-sdk";
      resetEnvCache();
      resetAgentProviderCache();

      const summary = await inspectAllAgentProviders(true);
      assert.equal(summary.configuredPreference, "antigravity-sdk");
      if (!summary.providers.find((p) => p.id === "antigravity-sdk")?.available) {
        assert.equal(summary.activeProviderId, "deterministic");
        assert.ok(
          summary.fallbackReason &&
            summary.fallbackReason.includes('AGENT_PROVIDER="antigravity-sdk"')
        );
      }
    } finally {
      if (prev === undefined) delete process.env.AGENT_PROVIDER;
      else process.env.AGENT_PROVIDER = prev;
      resetEnvCache();
      resetAgentProviderCache();
    }
  });
});
