# ClipForge Studio Architecture & Pipeline Guide

## Overview

ClipForge Studio runs as a unified local Windows x64 desktop application (and web dev server) combining an Electron shell, Next.js Standalone runtime, embedded SQLite WAL database, in-process persistent job worker, offline `whisper.cpp` ASR, and FFmpeg GPU/CPU rendering:

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Electron Main Process (electron/main.ts)                                  │
│ - Ephemeral 127.0.0.1 HTTP port + X-ClipForge-Desktop-Token injection     │
│ - Windows DPAPI safeStorage HTTP bridge (CLIPFORGE_SAFE_STORAGE_URL)      │
│ - Native file/folder/save dialogs, Explorer reveal, taskbar & OS alerts   │
│ - Rotating logs -> %APPDATA%\ClipForge\logs\clipforge.log                 │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ spawns Next.js Standalone (ELECTRON_RUN_AS_NODE=1)
                                ▼
┌─────────────────────────┐      127.0.0.1 HTTP + Range     ┌──────────────────────────┐
│  BrowserWindow / UI     │ ◄─────────────────────────────► │ Next.js App Router API   │
│  (Studio, /settings,    │   (Desktop Token + Cookie Guard) │ (Personal Auth, Upload/  │
│   Timeline, Renders)    │                                 │  Zero-Copy Import, Jobs) │
└─────────────────────────┘                                 └──────┬──────────┬────────┘
                                                                   │          │
                                             Prisma Metadata       ▼          ▼ Persistent Jobs
                                                        ┌───────────────────────────┐
                                                        │ Embedded SQLite WAL DB    │
                                                        │ (%APPDATA%\ClipForge\db\) │
                                                        └──────▲──────────────┬─────┘
                                                               │              │
┌─────────────────────────┐    Local Storage / .localref.json  │              ▼
│ LocalStorageAdapter     │ ◄──────────────────────────► ┌─────┴───────────────────────┐
│ (%APPDATA%\ClipForge\   │                              │ SqliteWorkerHost +          │
│  storage\ + zero-copy)  │                              │ AgentOrchestrator           │
└─────────────────────────┘                              │ (src/lib/queue/worker-host) │
                                                         └─────┬────────────────┬──────┘
                                                               │                │
                                                               ▼                ▼
                                                    ASR & Agent Providers   FFmpeg Engine
                                                    - whisper-cli.exe       - NVENC / AMF / QSV
                                                    - Ollama / Antigravity    with libx264 fallback
                                                    - Deterministic / Gemini- ASS burn-in, loudnorm
```

## Runtime Data & Security Model

- **Data Root Resolution (`src/lib/paths.ts`)**: Resolves `CLIPFORGE_DATA_DIR`, defaulting to `%APPDATA%\ClipForge` in Electron desktop builds and `./.clipforge-data` in local `npm run dev`. Subdirectories: `db/`, `storage/`, `models/whisper/`, `config/`, and `logs/`.
- **Auto-Generated Secrets**: On first boot, `AUTH_SECRET` and `STORAGE_SIGNING_SECRET` are generated with `crypto.randomBytes(32)` and persisted under `config/secrets.json` if unset in environment variables.
- **Encrypted Settings (`src/lib/settings/`)**: Runtime settings live in `config/settings.json` + SQLite, while optional `GEMINI_API_KEY` and `OPENAI_API_KEY` are encrypted at rest using Electron `safeStorage` (Windows DPAPI) via `CLIPFORGE_SAFE_STORAGE_URL`.
- **Loopback Desktop Guard (`src/lib/auth/desktop-guard.ts`, `src/middleware.ts`)**: When `CLIPFORGE_DESKTOP_TOKEN` is active, `/api/*` (except `/api/health` and signed `/api/files/*`) requires a matching `X-ClipForge-Desktop-Token` header (injected automatically by Electron's `webRequest` hook) or an `HttpOnly`, `SameSite=Strict` desktop session cookie, preventing untrusted local browser tabs or external processes from invoking local APIs.

## Database & Embedded Job Worker

- **SQLite WAL (`src/lib/db.ts`, `src/lib/db-schema.ts`)**: Enables `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000`. Zero-touch DDL initializes missing tables and indexes automatically at startup without requiring the Prisma CLI on user machines.
- **Persistent Job Queue (`src/lib/queue/queues.ts`, `src/lib/queue/worker-host.ts`)**:
  - Backed directly by `ProcessingJob` rows (replacing Redis + BullMQ).
  - Started automatically inside `src/instrumentation.ts` alongside Next.js (`workerAlive: true` in `/api/health`).
  - Dual concurrency pools: `analysis` queue (`concurrency = 2`) and `render` queue (`concurrency = 1`).
  - Atomic claim transitions, idempotency keys, exponential retry backoff, live progress updates, startup crash recovery for stale `PROCESSING` rows, and `AbortController`-driven job cancellation.

## Offline ASR (`whisper.cpp`), Hardware Encoding & Process Safety

- **Offline Transcription (`src/lib/providers/transcript/whisper-local-provider.ts`, `whisper-models.ts`)**:
  - Converts extracted audio to 16 kHz mono WAV via `ffmpeg.exe` and runs bundled Windows x64 `whisper-cli.exe` (`-ojf`) to populate segment and word-level timestamps (`wordsJson`).
  - Built-in model manager downloads, SHA-256/size-verifies, and atomically installs `tiny`, `base`, or `small` GGML models into `models/whisper/`.
  - Falls back gracefully to `DevTranscriptProvider` (FFmpeg audio activity segmentation) or imported `.srt`/`.vtt` captions if offline without a downloaded model.
- **GPU Encoder Detection & CPU Fallback (`src/lib/ffmpeg/encoders.ts`, `render-clip.ts`)**:
  - Probes `h264_nvenc`, `h264_amf`, and `h264_qsv` once per process and honors user encoder preference from `/settings`.
  - If hardware encoding fails on a filter/resolution edge case, `renderClipVideo()` automatically retries with `libx264` CPU encoding.
- **Process Registry (`src/lib/process-registry.ts`)**: Tracks every spawned `ffmpeg.exe`, `ffprobe.exe`, `whisper-cli.exe`, and Python bridge process with `windowsHide: true` and terminates entire process trees (`taskkill /PID <pid> /T /F` on Windows) on cancellation or shutdown.

## Multi-Agent Studio Workflow

The `AgentOrchestrator` (`src/lib/agents/orchestrator.ts`) executes on the embedded `analysis` queue (`RUN_AGENT_PIPELINE`) and persists every stage in `AgentWorkflowRun` and `AgentTask`:

1. **Project Director** (`src/lib/agents/specialists/project-director.ts`): Interprets editing instructions, target platform, aspect ratio, style, and clip count; produces the workflow DAG plan and governs human approval gates.
2. **Video Analysis Agent** (`src/lib/agents/specialists/video-analysis-agent.ts`): Analyzes timestamped `TranscriptSegment` rows, identifies topic shifts/hooks, and grounds every proposal against actual duration and transcript segments.
3. **Clip Selection Agent** (`src/lib/agents/specialists/clip-selection-agent.ts`): Ranks candidates by instruction alignment and platform fit, filters dangling context fragments, and deduplicates overlaps.
4. **Caption Agent** (`src/lib/agents/specialists/caption-agent.ts`): Prepares timed cues from real transcript segments (preserving `wordsJson` timings when present), detects emphasis words, and configures `CLEAN`, `BOLD`, or `WORD_BY_WORD` styling.
5. **Editing Agent** (`src/lib/agents/specialists/editing-agent.ts`): Synthesizes Zod-validated `StructuredEditPlan` JSON for each clip.
6. **Quality Control Agent** (`src/lib/agents/specialists/quality-control-agent.ts`):
   - **Pre-Render QC**: Checks source asset presence, timestamps, caption monotonicity, aspect ratio, and triggers bounded auto-revisions (max 2) by the Editing Agent if fixable errors occur.
   - **Post-Render QC**: Inspects rendered MP4 files via `ffprobe` for valid video/audio streams, exact aspect dimensions (`9:16`, `1:1`, `4:5`, `16:9`), duration tolerance, file size, and stored ASS captions before any render is marked `SUCCEEDED`.

See [antigravity-integration.md](./antigravity-integration.md) for configuring the optional Antigravity Python SDK or local Ollama runtimes.
