# ClipForge Studio

**ClipForge Studio** is a standalone **Windows x64 Personal Desktop Application** (and local Next.js workspace) that turns creator-owned long-form videos into vertical **9:16 (1080×1920)** (plus `1:1`, `4:5`, and `16:9`) H.264/AAC highlight clips with burned-in ASS captions.

Both `npm run dev` and the packaged Windows executables (`ClipForge-Setup-x64.exe` and `ClipForge-Portable-x64.exe`) run on a unified local stack with **zero Docker, zero PostgreSQL, zero Redis, and zero required API keys**.

## Key Capabilities

- **Zero-Setup Unified Local Runtime**: Electron shell + Next.js Standalone server + embedded **SQLite WAL** (`clipforge.db`, auto-migrated on launch) + built-in **persistent SQLite job worker** (`SqliteWorkerHost`, no separate worker terminal required).
- **Zero-Copy Local Media Import & Native Exports**: Select or drag-and-drop multi-GB `.mp4`, `.mov`, `.webm`, and `.mkv` files (plus optional `.srt` / `.vtt` captions) directly from disk without copying gigabytes over HTTP (optional copy-to-library toggle), and export clips via native Windows **Save As…**, **Export All Approved Clips to Folder…**, and **Show in File Explorer**.
- **True Offline Word-Level ASR (`whisper.cpp`)**: Bundled Windows x64 `whisper-cli.exe` with managed offline GGML models (`tiny`, `base` [default], `small`) stored in `%APPDATA%\ClipForge\models\whisper\`, producing accurate `wordsJson` timestamps for `WORD_BY_WORD`, `BOLD`, and `CLEAN` ASS captions. Includes automatic offline `dev` FFmpeg activity fallback and optional cloud providers (`gemini`, `openai`).
- **Windows GPU Hardware Encoding + CPU Fallback**: Automatically probes `h264_nvenc` (NVIDIA), `h264_amf` (AMD), and `h264_qsv` (Intel), and falls back seamlessly to `libx264` if a GPU driver rejects parameters.
- **Multi-Agent Studio Editing & Grounded Highlight Discovery**: 6-agent pipeline (`Project Director`, `Video Analysis`, `Clip Selection`, `Caption`, `Editing`, `Quality Control`) running offline via deterministic heuristics, optional local Ollama, or optional Antigravity Python SDK / Gemini API (encrypted at rest using Windows DPAPI via Electron `safeStorage`).
- **Explicit Rights Confirmation & Safe Subprocess Lifecycle**: Every import requires creator rights confirmation; all spawned `ffmpeg.exe`, `ffprobe.exe`, `whisper-cli.exe`, and optional Python subprocesses are tracked and cleanly terminated on job cancel or app exit.

---

## Tech Stack

- **Desktop Shell**: Electron (Context-isolated & sandboxed BrowserWindow, Windows DPAPI `safeStorage`, native file/folder dialogs, taskbar progress, native notifications, rotating logs)
- **Web App & API**: Next.js 16 Standalone (App Router, React 19, TypeScript), Tailwind CSS
- **Database**: Embedded SQLite (`PRAGMA journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`) + Prisma 6 + zero-touch startup DDL
- **Job Queue / Worker**: In-process persistent SQLite queue (`ProcessingJob` table, concurrency 2 for analysis / 1 for render, retry backoff, crash recovery, abortable child processes)
- **Media & ASR Engine**: `ffmpeg` / `ffprobe` (`h264_nvenc` / `h264_amf` / `h264_qsv` / `libx264`, `aac`, `libass`, `loudnorm`) + `whisper-cli.exe`

---

## Quick Start (Local Development)

1. Copy environment template (optional — `.env` is already preconfigured for zero-key local operation):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Install dependencies and generate the Prisma client:
   ```powershell
   npm install
   npm run db:generate
   ```
3. Launch the unified web + SQLite + embedded worker app:
   ```powershell
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000). The embedded SQLite database (`./.clipforge-data/db/clipforge.db`), default Personal Creator workspace, and background job worker initialize automatically on startup.

To run the Electron shell locally against the built standalone server:
```powershell
npm run build
npm run desktop:prepare
npm run desktop:dev
```

---

## Building Windows x64 Packages

```powershell
# Stage unpacked app directory (release/win-unpacked/ClipForge.exe)
npm run desktop:pack

# Build full Windows x64 NSIS Installer + Portable executable
npm run desktop:dist
```

Packaged artifacts are written under `release/`:
- `release/ClipForge-Setup-x64.exe` — Windows x64 NSIS installer (per-user install supported, Start Menu & Desktop shortcuts, clean uninstaller)
- `release/ClipForge-Portable-x64.exe` — Standalone portable Windows x64 executable
- `release/win-unpacked/ClipForge.exe` — Unpacked desktop application

Application data in desktop mode is stored under `%APPDATA%\ClipForge\` (`db/`, `storage/`, `models/whisper/`, `config/`, `logs/clipforge.log`), so installing under `C:\Program Files` or `%LOCALAPPDATA%\Programs` requires no elevated write permissions.

---

## Running Tests & Quality Checks

```powershell
npm run typecheck                             # TypeScript check (Next.js app, worker, tests)
npx tsc -p electron/tsconfig.json --noEmit    # TypeScript check (Electron main & preload)
npm run lint                                  # ESLint across repository
npm test                                      # Unit + SQLite queue + Whisper + FFmpeg integration tests
npm run build                                 # Production Next.js standalone build
```

---

## What Works Offline vs. Optional API Keys

| Feature | Zero-Key Offline Default | Optional Cloud / Local LLM Config (`/settings`) |
|---|---|---|
| Local file import, probe, 9:16 render + ASS captions | Zero-copy disk reference + FFmpeg (`NVENC`/`AMF`/`QSV`/`libx264`) | Same engine; configurable export folder & encoder |
| Word-level Speech Transcription | `whisper-local` (`whisper-cli.exe` + `tiny`/`base`/`small` GGML model) with `dev` FFmpeg activity fallback | `gemini` (`GEMINI_API_KEY`) or `openai` (`OPENAI_API_KEY`) |
| Clip Analysis & AI Studio Agents | `auto` -> `local-ollama` / `deterministic` local studio agents | `antigravity-sdk` (Python SDK), `local-ollama`, or `gemini` (key encrypted via Windows DPAPI) |
| Object Storage | Local filesystem under `%APPDATA%\ClipForge\storage` + zero-copy `.localref.json` pointers + HMAC-signed Range streaming | Optional S3-compatible bucket (`STORAGE_DRIVER="s3"`) |

See [docs/architecture.md](docs/architecture.md) for detailed architecture and pipeline documentation.
