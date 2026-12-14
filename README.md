# ClipForge Studio

> Turn long-form videos you own into vertical, captioned highlight clips — fully offline, on your Windows PC.

[![Latest release](https://img.shields.io/github/v/release/leehnard/ClipForge?label=download&style=for-the-badge)](https://github.com/leehnard/ClipForge/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue?style=for-the-badge)

**ClipForge Studio** is a Windows x64 desktop app that finds the best moments in your long videos and exports them as short **H.264/AAC clips** with burned-in captions. Output formats are **9:16** (1080×1920), `1:1`, `4:5` and `16:9`, ready for Shorts, Reels and TikTok.

It runs entirely on your machine: **no Docker, no database server, no account, and no API keys required.**

---

## Table of Contents

- [Download & Install](#download--install)
- [Quick Start](#quick-start)
- [Features](#features)
- [Offline vs. Optional Cloud Features](#offline-vs-optional-cloud-features)
- [System Requirements](#system-requirements)
- [Where Your Data Lives](#where-your-data-lives)
- [Troubleshooting](#troubleshooting)
- [Configuration](#configuration)
- [For Developers](#for-developers)
- [Documentation](#documentation)

---

## Download & Install

Get the latest version from the **[Releases page](https://github.com/leehnard/ClipForge/releases/latest)**.

| File | Best for |
|---|---|
| `ClipForge-Setup-x64.exe` | **Most users.** Installer with Start Menu and Desktop shortcuts, a choice of install folder, and a clean uninstaller. Installs per-user, so no admin rights are needed. |
| `ClipForge-Portable-x64.exe` | No installation. Run it from any folder or USB drive. |

> [!NOTE]
> The builds are not code-signed yet, so Windows SmartScreen may show **"Windows protected your PC"**. Click **More info → Run anyway**. You can confirm your download is intact by comparing its SHA-256 checksum (`Get-FileHash <file>` in PowerShell) with the value shown next to the file on the release page.

---

## Quick Start

1. Install and launch **ClipForge Studio**. The local database and worker start automatically.
2. **Import a video** by selecting or dragging in an `.mp4`, `.mov`, `.webm` or `.mkv` file. You can optionally add an `.srt` or `.vtt` caption file. You'll be asked to confirm that you own the rights to the video.
3. **Let it analyze.** ClipForge transcribes the audio with word-level timestamps and proposes highlight clips.
4. **Review and approve** the clips you like. Pick an aspect ratio and caption style (`WORD_BY_WORD`, `BOLD` or `CLEAN`).
5. **Export** with **Save As…**, **Export All Approved Clips to Folder…**, or **Show in File Explorer**.

On first use, the offline speech model (`base` by default) is stored locally. You can switch between `tiny`, `base` and `small` in **Settings**.

---

## Features

- **Zero-setup local runtime.** The Electron shell, Next.js server, embedded SQLite database and background job worker all run in one app. The database migrates automatically on launch.
- **Zero-copy import.** Multi-GB files are referenced directly from disk, so nothing is copied unless you turn on *copy to library*.
- **Offline word-level transcription.** Bundled `whisper.cpp` with managed GGML models (`tiny`, `base`, `small`) produces accurate word timestamps for captions.
- **GPU-accelerated export with CPU fallback.** ClipForge probes for NVIDIA `h264_nvenc`, AMD `h264_amf` and Intel `h264_qsv`, and falls back to `libx264` if a GPU driver rejects the job.
- **Burned-in ASS captions** in three styles: `WORD_BY_WORD`, `BOLD` and `CLEAN`.
- **Multi-agent highlight discovery.** A six-agent pipeline (Project Director, Video Analysis, Clip Selection, Caption, Editing, Quality Control) runs offline with deterministic heuristics. It can optionally use a local Ollama model, the Antigravity Python SDK, or the Gemini API.
- **Privacy and safety.**
  - Rights confirmation is required on every import.
  - API keys are encrypted at rest with Windows DPAPI.
  - All `ffmpeg`, `ffprobe` and `whisper-cli` processes are tracked and terminated on cancel or exit.

---

## Offline vs. Optional Cloud Features

Everything works with no keys. Cloud and local-LLM providers are optional upgrades, configured in **Settings**.

| Feature | Default (offline, no keys) | Optional upgrade |
|---|---|---|
| Import, probe, render and captions | FFmpeg (`NVENC` / `AMF` / `QSV` / `libx264`) | Configurable export folder and encoder |
| Transcription | `whisper-local` (`tiny` / `base` / `small`), with an FFmpeg activity fallback | `gemini` or `openai` |
| Clip analysis and AI agents | `auto`, falling back to deterministic local agents | `antigravity-sdk`, `local-ollama` or `gemini` |
| Storage | Local filesystem with signed range streaming | S3-compatible bucket (`STORAGE_DRIVER="s3"`) |

---

## System Requirements

- **OS:** Windows 64-bit (x64). The packages are built for Windows x64 only.
- **Recommended:** a multi-core CPU and plenty of RAM and disk space. Long videos and the larger `small` speech model use more resources.
- **GPU (optional):** NVIDIA, AMD or Intel graphics with a current driver for hardware encoding. Without one, export uses the CPU.

---

## Where Your Data Lives

In the desktop app, everything is stored under `%APPDATA%\ClipForge\`:

| Path | Contents |
|---|---|
| `db\` | SQLite database (`clipforge.db`) |
| `storage\` | Imported references and rendered clips |
| `models\whisper\` | Downloaded speech models |
| `config\` | Settings and generated secrets |
| `logs\clipforge.log` | Rotating application log |

To uninstall completely, remove the app and then delete `%APPDATA%\ClipForge\`.

---

## Troubleshooting

| Problem | What to try |
|---|---|
| SmartScreen blocks the installer | Click **More info → Run anyway**. See [Download & Install](#download--install). |
| Export is slow | No compatible GPU encoder was found, so it's using the CPU (`libx264`). Update your graphics driver. |
| GPU export fails | ClipForge retries automatically on the CPU. If it still fails, check the log. |
| Transcription is inaccurate | Switch to the `small` model in **Settings**, or supply your own `.srt` / `.vtt` file on import. |
| Something went wrong | Open `%APPDATA%\ClipForge\logs\clipforge.log` and include it when you [open an issue](https://github.com/leehnard/ClipForge/issues). |

---

## Configuration

The packaged app works without any configuration. For development, copy the template and adjust as needed:

```powershell
Copy-Item .env.example .env
```

Every option is documented inline in [`.env.example`](.env.example): storage driver, upload limits, transcription provider, AI provider, Ollama and S3 settings, and FFmpeg path overrides. Never commit real secrets, because `.env` is git-ignored.

---

## For Developers

**Stack:** Electron (context-isolated, sandboxed), Next.js 16 (App Router, React 19, TypeScript, Tailwind CSS), SQLite (WAL) with Prisma 6, an in-process persistent job queue, `ffmpeg` / `ffprobe` and `whisper.cpp`.

### Run locally

```powershell
Copy-Item .env.example .env      # optional
npm install
npm run db:generate
npm run dev                      # http://localhost:3000
```

Run the Electron shell against a production build:

```powershell
npm run build
npm run desktop:prepare
npm run desktop:dev
```

### Build the Windows packages

```powershell
npm run desktop:pack    # unpacked app -> release/win-unpacked/
npm run desktop:dist    # NSIS installer + portable exe -> release/
```

Build output goes to `release/`, which is git-ignored. Publish the installers as **GitHub Release assets** rather than committing them. GitHub rejects files over 100 MB.

### Test and quality checks

```powershell
npm run typecheck                             # Next.js app, worker, tests
npx tsc -p electron/tsconfig.json --noEmit    # Electron main and preload
npm run lint
npm test                                      # unit, queue, Whisper and FFmpeg integration tests
npm run test:e2e                              # Playwright end-to-end tests
npm run build                                 # production Next.js standalone build
```

---

## Documentation

- [Architecture and pipeline](docs/architecture.md)
- [Antigravity SDK integration](docs/antigravity-integration.md)

---

## Responsible Use

ClipForge is built for **content you created or have the rights to use**. You are responsible for complying with copyright law and platform terms.
</Content>
