# Antigravity Runtime Integration & Limitations

## Verified Environment Findings

ClipForge implements an explicit `AgentProvider` abstraction (`src/lib/agents/types.ts`) separating the 6-agent editing workflow from the underlying AI execution runtime:

1. **`AntigravitySdkBridgeProvider`** (`src/lib/agents/providers/antigravity-sdk-provider.ts` + `scripts/antigravity_bridge.py`)
   - Integrates with the official, documented **`google-antigravity` Python SDK** (`Agent`, `LocalOpenAIAgentConfig`, `LiteRTAgentConfig`, `LocalAgentConfig`, `CapabilitiesConfig`).
   - Supports zero-API-key local inference via Ollama (`LocalOpenAIAgentConfig`) or on-device LiteRT-LM (`LiteRTAgentConfig`).
   - Runs with `CapabilitiesConfig(enabled_tools=[])` so the agent cannot execute shell commands, access the filesystem, or call external URLs during media planning.
2. **`LocalOllamaAgentProvider`** (`src/lib/agents/providers/local-ollama-provider.ts`)
   - Calls local Ollama (`OLLAMA_BASE_URL`, default `http://127.0.0.1:11434/api/chat`) directly with strict JSON mode and zero API keys.
3. **`DeterministicStudioAgentProvider`** (`src/lib/agents/providers/deterministic-provider.ts`)
   - Always available out of the box with zero API keys or external services. Executes all 6 specialized agent roles using instruction-aware lexical scoring, transcript grounding, dangling-context detection, emphasis keyword extraction, edit-plan assembly, and FFprobe/storage Quality Control.
4. **`GeminiAgentProvider`** (`src/lib/agents/providers/gemini-provider.ts`)
   - Disabled in `AGENT_PROVIDER=auto` mode. Only used if the operator explicitly sets `AGENT_PROVIDER=gemini` and `GEMINI_API_KEY` server-side.

## Exact Current Limitation on This Machine

- The Antigravity IDE / desktop assistant does **not** expose a documented public runtime API that an external Next.js web application can call directly without the `google-antigravity` Python SDK.
- In this workspace environment:
  - Python 3.14 and Ollama (`http://127.0.0.1:11434`) are installed.
  - **`google-antigravity` is NOT installed** (`pip list` lacks it) and **0 Ollama models are pulled** (`ollama list` is empty).
  - `/api/health` and the Studio UI Agent Activity Panel invoke `scripts/antigravity_bridge.py --check` and `GET /api/tags` to report this honestly without faking runtime readiness.
- Therefore, in `AGENT_PROVIDER=auto` mode, ClipForge runs automatically on `DeterministicStudioAgentProvider` so the entire 6-agent pipeline and FFmpeg studio work end-to-end immediately with zero API keys.

## Enabling Local Antigravity SDK Execution (Zero API Key)

### Option A: Antigravity SDK + Local Ollama (Zero API Key)
```bash
pip install google-antigravity
ollama pull gemma4:latest
```
Set in `.env`:
```env
AGENT_PROVIDER="antigravity-sdk"
ANTIGRAVITY_BACKEND="ollama"
OLLAMA_BASE_URL="http://127.0.0.1:11434"
OLLAMA_MODEL="gemma4:latest"
```

### Option B: Antigravity SDK + On-Device LiteRT-LM (Zero API Key)
```bash
pip install google-antigravity litert-lm
litert-lm import --from-huggingface-repo=litert-community/gemma-4-26B-A4B-it-litert-lm gemma-4-26B-A4B-it-web.litertlm gemma4-26b
```
Set in `.env`:
```env
AGENT_PROVIDER="antigravity-sdk"
ANTIGRAVITY_BACKEND="litert"
ANTIGRAVITY_LITERT_MODEL_PATH="~/.litert-lm/models/gemma4-26b/model.litertlm"
```

### Security Rules Enforced
- Never place API keys or secrets in `NEXT_PUBLIC_*` environment variables.
- All transcript text, project titles, and editing briefs are wrapped in `<UNTRUSTED_*>` delimiters.
- Every agent JSON output is validated with Zod and grounded strictly against persisted `TranscriptSegment` timestamps and `SourceVideo.durationSec`.
