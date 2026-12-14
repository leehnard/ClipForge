"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  FileVideo,
  FolderOpen,
  Globe,
  Info,
  Loader2,
  Search,
  Sparkles,
  Subtitles,
  UploadCloud,
} from "lucide-react";
import { cn, formatBytes } from "@/lib/format";
import type { UrlInspectionResult } from "@/lib/validation/source-url";
import {
  ALLOWED_TRANSCRIPTION_LANGUAGES,
  TRANSCRIPTION_LANGUAGE_LABELS,
  type TranscriptionLanguage,
} from "@/lib/validation/upload";
import { StatusBadge } from "./StatusBadge";

interface UploadVideoFormProps {
  projectId?: string;
  maxUploadSizeMb: number;
  allowCreateFields?: boolean;
  onCompleted: (projectId: string) => void;
  onCancel?: () => void;
}

const INSTRUCTION_PRESETS = [
  "Find high-retention hooks, bold dynamic captions, and remove slow intros.",
  "Extract top educational takeaways with clean captions for LinkedIn & YouTube Shorts.",
  "Focus on high-energy reactions and punchy stories with word-by-word captions.",
];

export function UploadVideoForm({
  projectId,
  maxUploadSizeMb,
  allowCreateFields = false,
  onCompleted,
  onCancel,
}: UploadVideoFormProps) {
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceTab, setSourceTab] = useState<"file" | "url">("file");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [editingInstructions, setEditingInstructions] = useState(
    "Identify the strongest hooks and self-contained takeaways with clean pacing and accurate captions."
  );
  const [targetPlatform, setTargetPlatform] = useState<
    "tiktok" | "reels" | "shorts" | "youtube" | "linkedin"
  >("tiktok");
  const [outputAspectRatio, setOutputAspectRatio] = useState<
    "9:16" | "1:1" | "4:5" | "16:9"
  >("9:16");
  const [editingStyle, setEditingStyle] = useState<
    | "dynamic"
    | "viral_reaction"
    | "streamer_split"
    | "subject_spotlight"
    | "clean"
    | "podcast"
    | "educational"
    | "cinematic"
  >("dynamic");
  const [defaultCaptionTheme, setDefaultCaptionTheme] = useState<
    "CLEAN" | "BOLD" | "WORD_BY_WORD"
  >("BOLD");
  const [transcriptionLanguage, setTranscriptionLanguage] =
    useState<TranscriptionLanguage>("auto");
  const [desiredClipCount, setDesiredClipCount] = useState<number>(5);

  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [inspectingUrl, setInspectingUrl] = useState(false);
  const [urlInspection, setUrlInspection] = useState<UrlInspectionResult | null>(
    null
  );
  const [referenceUrl, setReferenceUrl] = useState("");
  const [discoveredThumbUrl, setDiscoveredThumbUrl] = useState("");

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [subtitleFile, setSubtitleFile] = useState<File | null>(null);
  const [localVideoRef, setLocalVideoRef] = useState<{
    filePath: string;
    fileName: string;
    sizeBytes?: number;
  } | null>(null);
  const [localSubtitleRef, setLocalSubtitleRef] = useState<{
    filePath: string;
    fileName: string;
  } | null>(null);
  const [copyToLibrary, setCopyToLibrary] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    setIsDesktop(Boolean(window.clipforgeDesktop?.isDesktop));
  }, []);
  const [createdProjectId, setCreatedProjectId] = useState<string | undefined>(
    projectId
  );
  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [uploadedBytes, setUploadedBytes] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const maxBytes = maxUploadSizeMb * 1024 * 1024;

  const handleVideoSelected = (file: File | null) => {
    setError(null);
    if (!file) {
      setVideoFile(null);
      setLocalVideoRef(null);
      return;
    }
    const dotIdx = file.name.lastIndexOf(".");
    const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
    if (![".mp4", ".mov", ".webm", ".mkv"].includes(ext)) {
      setError(
        `Unsupported file extension "${ext || "none"}". Choose an MP4, MOV, WebM, or MKV file.`
      );
      return;
    }

    const desktopPath = window.clipforgeDesktop?.isDesktop
      ? window.clipforgeDesktop.getPathForDroppedFile(file)
      : null;

    if (desktopPath) {
      if (file.size <= 0) {
        setError("Selected video file is empty.");
        return;
      }
      setVideoFile(null);
      setLocalVideoRef({
        filePath: desktopPath,
        fileName: file.name,
        sizeBytes: file.size,
      });
    } else {
      if (file.size <= 0 || file.size > maxBytes) {
        setError(`File must be between 1 byte and ${maxUploadSizeMb} MB.`);
        return;
      }
      setLocalVideoRef(null);
      setVideoFile(file);
    }

    if (allowCreateFields && !title.trim()) {
      const base = file.name
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim();
      if (base.length >= 2) {
        setTitle(base.slice(0, 100));
      }
    }
  };

  const handleDesktopOpenVideo = async () => {
    if (!window.clipforgeDesktop?.isDesktop) {
      videoInputRef.current?.click();
      return;
    }
    setError(null);
    const res = await window.clipforgeDesktop.openVideoDialog();
    if (res.canceled || !res.filePath) return;

    const name = res.fileName || res.filePath.split(/[\\/]/).pop() || "video.mp4";
    const dotIdx = name.lastIndexOf(".");
    const ext = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : "";
    if (![".mp4", ".mov", ".webm", ".mkv"].includes(ext)) {
      setError(
        `Unsupported file extension "${ext || "none"}". Choose an MP4, MOV, WebM, or MKV file.`
      );
      return;
    }

    setVideoFile(null);
    setLocalVideoRef({
      filePath: res.filePath,
      fileName: name,
      sizeBytes: res.sizeBytes,
    });
    if (allowCreateFields && !title.trim()) {
      const base = name
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim();
      if (base.length >= 2) {
        setTitle(base.slice(0, 100));
      }
    }
  };

  const handleDesktopOpenSubtitle = async () => {
    if (!window.clipforgeDesktop?.isDesktop) {
      subtitleInputRef.current?.click();
      return;
    }
    setError(null);
    const res = await window.clipforgeDesktop.openSubtitleDialog();
    if (res.canceled || !res.filePath) return;
    const name = res.fileName || res.filePath.split(/[\\/]/).pop() || "subs.srt";
    setSubtitleFile(null);
    setLocalSubtitleRef({ filePath: res.filePath, fileName: name });
  };

  const handleSubtitleSelected = (file: File | null) => {
    setError(null);
    if (!file) {
      setSubtitleFile(null);
      setLocalSubtitleRef(null);
      return;
    }
    const dotIdx = file.name.lastIndexOf(".");
    const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
    if (![".srt", ".vtt"].includes(ext)) {
      setError("Optional subtitle sidecar must be an .srt or .vtt file.");
      return;
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
      setError("Subtitle file must be between 1 byte and 5 MB.");
      return;
    }
    setLocalSubtitleRef(null);
    setSubtitleFile(file);
  };

  const handleInspectUrl = async () => {
    if (!sourceUrlInput.trim()) return;
    setInspectingUrl(true);
    setError(null);
    setUrlInspection(null);
    try {
      const res = await fetch("/api/media/inspect-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: sourceUrlInput.trim() }),
      });
      const data = (await res.json()) as UrlInspectionResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to inspect source URL.");
      }
      setUrlInspection(data);
      if (data.isYouTube) {
        setReferenceUrl(data.canonicalUrl);
        if (data.title && !title.trim()) {
          setTitle(data.title);
        }
        if (data.thumbnailUrl) {
          setDiscoveredThumbUrl(data.thumbnailUrl);
        }
      } else if (data.valid && data.normalizedUrl) {
        setReferenceUrl(data.normalizedUrl);
        if (data.filename && !title.trim()) {
          setTitle(
            data.filename
              .replace(/\.[^.]+$/, "")
              .replace(/[_-]+/g, " ")
              .slice(0, 100)
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "URL inspection failed.");
    } finally {
      setInspectingUrl(false);
    }
  };

  const canImportRemoteDirectUrl =
    sourceTab === "url" &&
    urlInspection !== null &&
    !urlInspection.isYouTube &&
    urlInspection.valid &&
    Boolean(urlInspection.normalizedUrl);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!ownershipConfirmed) {
      setError(
        'You must confirm: "I own this video or have the right to edit and export it."'
      );
      return;
    }

    if (sourceTab === "file" && !videoFile && !localVideoRef) {
      setError("Please select a local video file to upload.");
      return;
    }

    if (sourceTab === "url" && !canImportRemoteDirectUrl && !videoFile && !localVideoRef) {
      setError(
        urlInspection?.isYouTube
          ? "YouTube links save title/thumbnail metadata only. Switch to Upload File or attach your downloaded MP4 below."
          : "Inspect and validate a direct https:// MP4/MOV/WebM URL, or switch to Upload File."
      );
      return;
    }

    setSubmitting(true);
    setUploadPercent(0);
    setUploadedBytes(0);

    try {
      let targetProjectId = projectId ?? createdProjectId;
      if (!targetProjectId) {
        const createRes = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim() || "Untitled Studio Project",
            description: description.trim() || undefined,
            referenceUrl: referenceUrl.trim() || undefined,
            editingInstructions: editingInstructions.trim() || undefined,
            targetPlatform,
            outputAspectRatio,
            editingStyle,
            defaultCaptionTheme,
            transcriptionLanguage,
            desiredClipCount,
            thumbnailUrl: discoveredThumbUrl || undefined,
          }),
        });
        const created = (await createRes.json()) as {
          project?: { id: string };
          error?: string;
        };
        if (!createRes.ok || !created.project) {
          throw new Error(created.error ?? "Failed to create project.");
        }
        targetProjectId = created.project.id;
        setCreatedProjectId(targetProjectId);
      }

      if (localVideoRef) {
        const importLocalRes = await fetch(
          `/api/projects/${targetProjectId}/import-local`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filePath: localVideoRef.filePath,
              subtitlePath: localSubtitleRef?.filePath ?? undefined,
              copyToLibrary,
              ownershipConfirmed: true,
            }),
          }
        );
        const importLocalData = (await importLocalRes.json()) as {
          error?: string;
        };
        if (!importLocalRes.ok) {
          throw new Error(
            importLocalData.error ?? "Failed to import local video file."
          );
        }
        setUploadPercent(100);
      } else if (videoFile) {
        const formData = new FormData();
        formData.append("ownershipConfirmed", "true");
        formData.append("video", videoFile);
        if (subtitleFile) {
          formData.append("subtitle", subtitleFile);
        }

        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", `/api/projects/${targetProjectId}/upload`, true);

          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable && evt.total > 0) {
              setUploadedBytes(evt.loaded);
              setUploadPercent(
                Math.min(99, Math.round((evt.loaded / evt.total) * 100))
              );
            }
          };

          xhr.onload = () => {
            let payload: { error?: string } = {};
            try {
              payload = JSON.parse(xhr.responseText) as { error?: string };
            } catch {
              // Non-JSON response
            }
            if (xhr.status >= 200 && xhr.status < 300) {
              setUploadPercent(100);
              resolve();
            } else {
              reject(
                new Error(payload.error ?? `Upload failed (${xhr.status}).`)
              );
            }
          };

          xhr.onerror = () => reject(new Error("Network error during upload."));
          xhr.send(formData);
        });
      } else if (
        canImportRemoteDirectUrl &&
        urlInspection &&
        !urlInspection.isYouTube &&
        urlInspection.normalizedUrl
      ) {
        const importRes = await fetch(
          `/api/projects/${targetProjectId}/import-url`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sourceUrl: urlInspection.normalizedUrl,
              ownershipConfirmed: true,
            }),
          }
        );
        const importData = (await importRes.json()) as { error?: string };
        if (!importRes.ok) {
          throw new Error(importData.error ?? "Failed to import source URL.");
        }
      }

      onCompleted(targetProjectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Project start failed.");
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {allowCreateFields && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="proj-title"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Project Name
              </label>
              <input
                id="proj-title"
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Founder Podcast Ep. 14 — Growth Systems"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="proj-desc"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Creator Notes (optional)
              </label>
              <input
                id="proj-desc"
                type="text"
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Episode context or speaker names"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="proj-instructions"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                AI Editing Instructions
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Guides Project Director, Selection, Caption & Editing agents
              </span>
            </div>
            <textarea
              id="proj-instructions"
              rows={3}
              maxLength={2000}
              value={editingInstructions}
              onChange={(e) => setEditingInstructions(e.target.value)}
              placeholder="Describe what moments to prioritize, pacing, framing, and caption tone..."
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {INSTRUCTION_PRESETS.map((preset, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setEditingInstructions(preset)}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 transition hover:border-indigo-400 hover:text-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  + {preset.slice(0, 44)}...
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Target Platform
              </span>
              <select
                value={targetPlatform}
                onChange={(e) =>
                  setTargetPlatform(
                    e.target.value as typeof targetPlatform
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="tiktok">TikTok</option>
                <option value="reels">Instagram Reels</option>
                <option value="shorts">YouTube Shorts</option>
                <option value="linkedin">LinkedIn Video</option>
                <option value="youtube">YouTube Highlight</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Output Aspect
              </span>
              <select
                value={outputAspectRatio}
                onChange={(e) =>
                  setOutputAspectRatio(
                    e.target.value as typeof outputAspectRatio
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="9:16">9:16 Vertical (1080×1920)</option>
                <option value="4:5">4:5 Portrait (1080×1350)</option>
                <option value="1:1">1:1 Square (1080×1080)</option>
                <option value="16:9">16:9 Widescreen (1920×1080)</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Editing / Reference Style
              </span>
              <select
                aria-label="Editing Style"
                value={editingStyle}
                onChange={(e) => {
                  const val = e.target.value as typeof editingStyle;
                  setEditingStyle(val);
                  if (val === "streamer_split") {
                    setDefaultCaptionTheme("WORD_BY_WORD");
                  } else if (val === "clean") {
                    setDefaultCaptionTheme("CLEAN");
                  } else if (val === "viral_reaction" || val === "subject_spotlight") {
                    setDefaultCaptionTheme("BOLD");
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="dynamic">Dynamic Social</option>
                <option value="viral_reaction">Viral Reaction &amp; Fast-Cut (60fps Ref)</option>
                <option value="streamer_split">Streamer Split-Screen Pro</option>
                <option value="subject_spotlight">Subject Spotlight 9:16</option>
                <option value="podcast">Podcast Focus</option>
                <option value="educational">Educational</option>
                <option value="clean">Clean Minimal</option>
                <option value="cinematic">Cinematic Fades</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Caption Style
              </span>
              <select
                value={defaultCaptionTheme}
                onChange={(e) =>
                  setDefaultCaptionTheme(
                    e.target.value as typeof defaultCaptionTheme
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="BOLD">Bold Social</option>
                <option value="WORD_BY_WORD">Word-by-Word</option>
                <option value="CLEAN">Clean Subtitle</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Caption Language
              </span>
              <select
                aria-label="Caption Language"
                value={transcriptionLanguage}
                onChange={(e) =>
                  setTranscriptionLanguage(
                    e.target.value as TranscriptionLanguage
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                {ALLOWED_TRANSCRIPTION_LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {TRANSCRIPTION_LANGUAGE_LABELS[lang]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Target Clips
              </span>
              <input
                type="number"
                min={1}
                max={12}
                value={desiredClipCount}
                onChange={(e) =>
                  setDesiredClipCount(
                    Math.max(1, Math.min(12, Number(e.target.value) || 5))
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </label>
          </div>
        </div>
      )}

      {/* Source Tabs: File vs URL */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setSourceTab("file")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
              sourceTab === "file"
                ? "bg-indigo-600 text-white"
                : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            )}
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Upload Video File
          </button>
          <button
            type="button"
            onClick={() => setSourceTab("url")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
              sourceTab === "url"
                ? "bg-indigo-600 text-white"
                : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            )}
          >
            <Globe className="h-3.5 w-3.5" />
            Source URL (YouTube Metadata / Direct MP4)
          </button>
        </div>

        {sourceTab === "url" && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="url"
                value={sourceUrlInput}
                onChange={(e) => setSourceUrlInput(e.target.value)}
                placeholder="https://youtube.com/watch?v=... or https://cdn.example.com/my-video.mp4"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <button
                type="button"
                disabled={inspectingUrl || !sourceUrlInput.trim()}
                onClick={handleInspectUrl}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
              >
                {inspectingUrl ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Inspect URL
              </button>
            </div>

            {urlInspection && urlInspection.isYouTube && (
              <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-100">
                {urlInspection.thumbnailUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={urlInspection.thumbnailUrl}
                    alt={urlInspection.title ?? "YouTube video thumbnail"}
                    className="h-14 w-24 shrink-0 rounded-md object-cover"
                  />
                )}
                <div className="space-y-1">
                  <div className="font-semibold">
                    {urlInspection.title ?? `YouTube Video (${urlInspection.videoId})`}
                  </div>
                  <p className="leading-relaxed opacity-90">
                    {urlInspection.guidance}
                  </p>
                </div>
              </div>
            )}

            {urlInspection && !urlInspection.isYouTube && (
              <div
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
                  urlInspection.valid
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                )}
              >
                <Info className="h-4 w-4 shrink-0" />
                <span>
                  {urlInspection.valid
                    ? `Verified direct media URL (${urlInspection.filename ?? "video"} · ${urlInspection.contentType ?? "video"}). Ready to import & transcribe.`
                    : urlInspection.error}
                </span>
              </div>
            )}
          </div>
        )}

        {(sourceTab === "file" || urlInspection?.isYouTube) && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {isDesktop
                  ? "Local Video File (MP4, MOV, WebM, MKV · No Size Limit)"
                  : `Direct Local Video File (MP4, MOV, WebM, MKV · up to ${maxUploadSizeMb} MB)`}
              </label>
              {isDesktop && (
                <button
                  type="button"
                  onClick={() => void handleDesktopOpenVideo()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Choose Local File…
                </button>
              )}
            </div>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleVideoSelected(e.dataTransfer.files?.[0] ?? null);
              }}
              onClick={() => {
                if (isDesktop) {
                  void handleDesktopOpenVideo();
                } else {
                  videoInputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (isDesktop) {
                    void handleDesktopOpenVideo();
                  } else {
                    videoInputRef.current?.click();
                  }
                }
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition",
                dragActive
                  ? "border-indigo-500 bg-indigo-500/10"
                  : "border-slate-300 bg-slate-50/70 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900/60 dark:hover:border-indigo-500"
              )}
            >
              <input
                ref={videoInputRef}
                type="file"
                accept=".mp4,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska"
                className="hidden"
                onChange={(e) =>
                  handleVideoSelected(e.target.files?.[0] ?? null)
                }
              />
              {localVideoRef ? (
                <div className="flex items-center gap-3 text-left">
                  <FileVideo className="h-8 w-8 shrink-0 text-indigo-500" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {localVideoRef.fileName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {typeof localVideoRef.sizeBytes === "number"
                        ? `${formatBytes(localVideoRef.sizeBytes)} · `
                        : ""}
                      Zero-copy reference ({localVideoRef.filePath})
                    </div>
                  </div>
                </div>
              ) : videoFile ? (
                <div className="flex items-center gap-3 text-left">
                  <FileVideo className="h-8 w-8 shrink-0 text-indigo-500" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {videoFile.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {formatBytes(videoFile.size)} · Click to replace file
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <UploadCloud className="mb-2 h-8 w-8 text-slate-400" />
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    Drop your video file here or click to browse
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Source media stays untouched; AI agents plan edits and FFmpeg renders outputs.
                  </div>
                </>
              )}
            </div>

            {isDesktop && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <input
                  type="checkbox"
                  checked={copyToLibrary}
                  onChange={(e) => setCopyToLibrary(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-400 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  Copy video into ClipForge library (uncheck for instant zero-copy reference)
                </span>
              </label>
            )}
          </div>
        )}
      </div>

      {/* Optional SRT/VTT sidecar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/50">
        <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
          <Subtitles className="h-4 w-4 text-slate-400" />
          <span>
            {localSubtitleRef
              ? `Attached captions: ${localSubtitleRef.fileName}`
              : subtitleFile
                ? `Attached captions: ${subtitleFile.name}`
                : "Optional: attach existing .srt or .vtt transcript"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={subtitleInputRef}
            type="file"
            accept=".srt,.vtt"
            className="hidden"
            onChange={(e) => handleSubtitleSelected(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            onClick={() => {
              if (isDesktop) {
                void handleDesktopOpenSubtitle();
              } else {
                subtitleInputRef.current?.click();
              }
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            {subtitleFile || localSubtitleRef ? "Change" : "Attach .srt/.vtt"}
          </button>
          {(subtitleFile || localSubtitleRef) && (
            <button
              type="button"
              onClick={() => {
                setSubtitleFile(null);
                setLocalSubtitleRef(null);
              }}
              className="text-slate-500 hover:text-rose-500"
            >
              Remove
            </button>
          )}
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-slate-800 dark:text-amber-100">
        <input
          type="checkbox"
          checked={ownershipConfirmed}
          onChange={(e) => setOwnershipConfirmed(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-slate-400 text-indigo-600 focus:ring-indigo-500"
        />
        <span className="font-medium leading-relaxed">
          I own this video or have the right to edit and export it.
        </span>
      </label>

      {submitting && videoFile && (
        <div className="space-y-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
          <div className="flex items-center justify-between text-xs">
            <StatusBadge label="Uploading" />
            <span className="font-mono text-sky-700 dark:text-sky-300">
              {uploadPercent}% ({formatBytes(uploadedBytes)} /{" "}
              {formatBytes(videoFile?.size)})
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div
              className="h-full bg-sky-500 transition-all duration-150"
              style={{ width: `${uploadPercent}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      <div className="flex items-center justify-end gap-2.5 pt-2">
        {onCancel && (
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={
            submitting ||
            !ownershipConfirmed ||
            (!videoFile && !localVideoRef && !canImportRemoteDirectUrl)
          }
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitting ? "Launching AI Studio..." : "Generate Clips"}
        </button>
      </div>
    </form>
  );
}
