"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  Film,
  Info,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";
import type { CaptionTheme, CropMode } from "@prisma/client";
import { resolveShowCaptionBackground } from "@/lib/captions/caption-presets";
import {
  isPlaceholderTranscriptSegments,
  type TranscriptRuntimeStatus,
} from "@/lib/captions/transcript-status";
import { resolveAspectRatioDimensions } from "@/lib/ffmpeg/crop";
import {
  cn,
  formatTimecode,
  parseTimecodeInput,
} from "@/lib/format";
import type {
  CaptionCueOverride,
  SerializedClipCandidate,
  SerializedProjectSummary,
  SerializedRenderOutput,
  SerializedSourceVideo,
  SerializedTranscriptSegment,
} from "@/lib/serializers";
import {
  applyReferenceStyleToSettings,
  REFERENCE_STYLE_PROFILES,
  resetAllVisualEffects,
} from "@/lib/styles/reference-styles";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  PACING_CADENCES,
  REFERENCE_STYLES,
  SUBJECT_EMPHASIS_MODES,
  WATERMARK_POSITIONS,
  type AspectRatio,
  type LayoutMode,
  type PacingCadence,
  type ReferenceStyleId,
  type RenderSettings,
  type StreamLayoutConfig,
  type SubjectEmphasisMode,
  type WatermarkPosition,
} from "@/lib/validation/clip";
import { StatusBadge } from "./StatusBadge";
import {
  findNearestSubjectBox,
  LiveCaptionOverlay,
  StreamSplitPreview,
  interpolateGameplayX,
} from "./StreamSplitPreview";

const FALLBACK_STREAM_LAYOUT: StreamLayoutConfig = {
  webcamRect: { x: 0.01, y: 0.36, width: 0.24, height: 0.26 },
  gameplayRect: { x: 0.25, y: 0, width: 0.49, height: 1 },
  splitRatio: 0.35,
  autoTrackGameplay: true,
  gameplayTrack: [],
  subjectTrack: [],
  trackingMetrics: null,
  webcamSide: "left",
};

interface ClipEditorClientProps {
  project: SerializedProjectSummary;
  sourceVideo: SerializedSourceVideo | null;
  initialCandidate: SerializedClipCandidate;
  transcriptSegments: SerializedTranscriptSegment[];
  initialRenders: SerializedRenderOutput[];
  initialTranscriptRuntime?: TranscriptRuntimeStatus;
}

function buildInitialCues(
  candidate: SerializedClipCandidate,
  transcriptSegments: SerializedTranscriptSegment[],
  startSec: number,
  endSec: number
): CaptionCueOverride[] {
  const existing = candidate.edit?.captionSegments ?? [];
  if (existing.length > 0) return existing;
  return transcriptSegments
    .filter((s) => s.endSec > startSec && s.startSec < endSec)
    .map((s, idx) => ({
      id: `cue-${idx + 1}`,
      startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
      endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
      text: s.text,
    }));
}

export function ClipEditorClient({
  project,
  sourceVideo,
  initialCandidate,
  transcriptSegments,
  initialRenders,
  initialTranscriptRuntime,
}: ClipEditorClientProps) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const totalDuration = useMemo(() => {
    if (sourceVideo?.durationSec && sourceVideo.durationSec > 0) {
      return sourceVideo.durationSec;
    }
    const maxSeg = transcriptSegments.reduce(
      (max, seg) => Math.max(max, seg.endSec),
      initialCandidate.endSec
    );
    return Math.max(10, maxSeg);
  }, [sourceVideo, transcriptSegments, initialCandidate.endSec]);

  const [startSec, setStartSec] = useState<number>(
    initialCandidate.edit?.startSec ?? initialCandidate.startSec
  );
  const [endSec, setEndSec] = useState<number>(
    initialCandidate.edit?.endSec ?? initialCandidate.endSec
  );
  const [startInput, setStartInput] = useState<string>(
    formatTimecode(initialCandidate.edit?.startSec ?? initialCandidate.startSec)
  );
  const [endInput, setEndInput] = useState<string>(
    formatTimecode(initialCandidate.edit?.endSec ?? initialCandidate.endSec)
  );
  const [titleText, setTitleText] = useState<string>(
    initialCandidate.edit?.titleText ?? initialCandidate.title
  );
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(() => {
    const raw =
      initialCandidate.edit?.aspectRatio ??
      initialCandidate.suggestedAspectRatio ??
      "9:16";
    return (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(raw)
      ? (raw as AspectRatio)
      : "9:16";
  });
  const [captionTheme, setCaptionTheme] = useState<CaptionTheme>(
    initialCandidate.edit?.captionTheme ?? "CLEAN"
  );
  const [renderSettings, setRenderSettings] = useState<RenderSettings>(
    initialCandidate.edit?.renderSettings ?? { ...DEFAULT_RENDER_SETTINGS }
  );
  const [cropMode, setCropMode] = useState<CropMode>(
    initialCandidate.edit?.cropMode ?? initialCandidate.suggestedCropMode ?? "AUTO"
  );
  const [customX, setCustomX] = useState<number>(
    initialCandidate.edit?.customCropX ?? 0.22
  );
  const [customY, setCustomY] = useState<number>(
    initialCandidate.edit?.customCropY ?? 0
  );
  const [customWidth, setCustomWidth] = useState<number>(
    initialCandidate.edit?.customCropWidth ?? 0.56
  );
  const [customHeight, setCustomHeight] = useState<number>(
    initialCandidate.edit?.customCropHeight ?? 1
  );
  const [normalizeAudio, setNormalizeAudio] = useState<boolean>(
    initialCandidate.edit?.normalizeAudio ?? true
  );
  const [captionCues, setCaptionCues] = useState<CaptionCueOverride[]>(() =>
    buildInitialCues(
      initialCandidate,
      transcriptSegments,
      initialCandidate.edit?.startSec ?? initialCandidate.startSec,
      initialCandidate.edit?.endSec ?? initialCandidate.endSec
    )
  );

  const [playheadSec, setPlayheadSec] = useState<number>(startSec);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [loopRange, setLoopRange] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [rendering, setRendering] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renders, setRenders] = useState<SerializedRenderOutput[]>(initialRenders);
  const [previewMonitorMode, setPreviewMonitorMode] = useState<"split" | "source">(
    (initialCandidate.edit?.renderSettings?.layoutMode ?? "single") !== "single"
      ? "split"
      : "source"
  );
  const [styleUndoStack, setStyleUndoStack] = useState<
    Array<{ captionTheme: CaptionTheme; renderSettings: RenderSettings }>
  >([]);

  const handleRenderSettingsChange = (next: RenderSettings) => {
    setStyleUndoStack((prev) =>
      [...prev, { captionTheme, renderSettings }].slice(-15)
    );
    setRenderSettings(next);
  };

  const handleUndoStyle = () => {
    if (styleUndoStack.length === 0) return;
    const prevSnap = styleUndoStack[styleUndoStack.length - 1];
    setStyleUndoStack((s) => s.slice(0, -1));
    setCaptionTheme(prevSnap.captionTheme);
    setRenderSettings(prevSnap.renderSettings);
  };
  const [detectingLayout, setDetectingLayout] = useState(false);
  const [streamLayoutNotice, setStreamLayoutNotice] = useState<string | null>(null);

  const isPlaceholderCaptions = useMemo(
    () => isPlaceholderTranscriptSegments(transcriptSegments),
    [transcriptSegments]
  );

  const clipDuration = Math.max(0, Number((endSec - startSec).toFixed(2)));

  useEffect(() => {
    setStartInput(formatTimecode(startSec));
  }, [startSec]);

  useEffect(() => {
    setEndInput(formatTimecode(endSec));
  }, [endSec]);

  const hasPendingRender = renders.some(
    (r) => r.status === "QUEUED" || r.status === "PROCESSING"
  );

  useEffect(() => {
    if (!hasPendingRender) return;
    const id = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/projects/${project.id}/candidates/${initialCandidate.id}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = (await res.json()) as { renders: SerializedRenderOutput[] };
        setRenders(data.renders);
      } catch {
        // Ignore poll error
      }
    }, 2500);
    return () => clearInterval(id);
  }, [hasPendingRender, project.id, initialCandidate.id]);

  const syncVideoRange = (nextStart: number, nextEnd: number) => {
    const clampedStart = Math.max(0, Math.min(nextStart, totalDuration - 3));
    const clampedEnd = Math.min(
      totalDuration,
      Math.max(clampedStart + 3, nextEnd)
    );
    setStartSec(Number(clampedStart.toFixed(2)));
    setEndSec(Number(clampedEnd.toFixed(2)));
    if (videoRef.current) {
      if (
        videoRef.current.currentTime < clampedStart ||
        videoRef.current.currentTime > clampedEnd
      ) {
        videoRef.current.currentTime = clampedStart;
      }
    }
  };

  const handleTogglePlay = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < startSec || v.currentTime >= endSec - 0.1) {
        v.currentTime = startSec;
      }
      await v.play();
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const handleVideoTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    setPlayheadSec(v.currentTime);
    if (!v.paused && v.currentTime >= endSec) {
      if (loopRange) {
        v.currentTime = startSec;
      } else {
        v.pause();
        setIsPlaying(false);
      }
    }
  };

  const activeCue = useMemo(() => {
    return (
      captionCues.find(
        (c) => playheadSec >= c.startSec && playheadSec <= c.endSec
      ) ?? null
    );
  }, [captionCues, playheadSec]);

  const handleAutoDetectStreamLayout = async () => {
    if (!sourceVideo || project.isDemoData) return;
    setDetectingLayout(true);
    setStreamLayoutNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/detect-layout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startSec,
          endSec,
          aspectRatio,
        }),
      });
      const data = (await res.json()) as {
        isStreamingLayout?: boolean;
        reason?: string;
        suggestedStreamLayout?: StreamLayoutConfig | null;
        suggestedBeatTimestampsSec?: number[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Visual stream layout detection failed.");
      }
      const nextBeats =
        Array.isArray(data.suggestedBeatTimestampsSec) &&
        data.suggestedBeatTimestampsSec.length > 0
          ? data.suggestedBeatTimestampsSec
          : renderSettings.beatTimestampsSec;
      if (data.isStreamingLayout && data.suggestedStreamLayout) {
        setRenderSettings((prev) => ({
          ...prev,
          layoutMode: "stream_split",
          streamLayout: data.suggestedStreamLayout!,
          beatTimestampsSec: nextBeats,
          captionPosition:
            prev.captionPosition === "top" ? "bottom" : prev.captionPosition,
        }));
        setPreviewMonitorMode("split");
        setStreamLayoutNotice(
          data.reason ??
            "Detected streamer webcam + gameplay layout; enabled split-screen preview."
        );
      } else {
        setRenderSettings((prev) => ({
          ...prev,
          streamLayout: data.suggestedStreamLayout ?? prev.streamLayout,
          beatTimestampsSec: nextBeats,
        }));
        setStreamLayoutNotice(
          data.reason ??
            "No persistent side webcam detected automatically; you can still enable Stream Split or Subject Focus manually."
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to detect stream layout."
      );
    } finally {
      setDetectingLayout(false);
    }
  };

  const surroundingSegments = useMemo(() => {
    const winStart = Math.max(0, startSec - 15);
    const winEnd = Math.min(totalDuration, endSec + 15);
    return transcriptSegments.filter(
      (s) => s.endSec >= winStart && s.startSec <= winEnd
    );
  }, [transcriptSegments, startSec, endSec, totalDuration]);

  const overlayBoxStyle = useMemo(() => {
    const srcW = sourceVideo?.width ?? 1280;
    const srcH = sourceVideo?.height ?? 720;
    const srcAspect = srcW / srcH;
    const targetAspect = resolveAspectRatioDimensions(aspectRatio, {
      width: renderSettings.customAspectWidth,
      height: renderSettings.customAspectHeight,
    }).ratio;

    if (cropMode === "CUSTOM") {
      return {
        left: `${(customX * 100).toFixed(2)}%`,
        top: `${(customY * 100).toFixed(2)}%`,
        width: `${(customWidth * 100).toFixed(2)}%`,
        height: `${(customHeight * 100).toFixed(2)}%`,
      };
    }

    if (srcAspect >= targetAspect) {
      const widthPct = Math.min(100, (targetAspect / srcAspect) * 100);
      const leftPct =
        cropMode === "LEFT"
          ? 0
          : cropMode === "RIGHT"
            ? Math.max(0, 100 - widthPct)
            : Math.max(0, (100 - widthPct) / 2);
      return {
        left: `${leftPct.toFixed(2)}%`,
        top: "0%",
        width: `${widthPct.toFixed(2)}%`,
        height: "100%",
      };
    }

    const heightPct = Math.min(100, (srcAspect / targetAspect) * 100);
    return {
      left: "0%",
      top: `${((100 - heightPct) / 2).toFixed(2)}%`,
      width: "100%",
      height: `${heightPct.toFixed(2)}%`,
    };
  }, [
    sourceVideo,
    aspectRatio,
    renderSettings.customAspectWidth,
    renderSettings.customAspectHeight,
    cropMode,
    customX,
    customY,
    customWidth,
    customHeight,
  ]);

  const buildEditPayload = () => ({
    startSec,
    endSec,
    titleText: titleText.trim() || initialCandidate.title,
    captionTheme,
    cropMode,
    aspectRatio,
    customCropX: cropMode === "CUSTOM" ? customX : null,
    customCropY: cropMode === "CUSTOM" ? customY : null,
    customCropWidth: cropMode === "CUSTOM" ? customWidth : null,
    customCropHeight: cropMode === "CUSTOM" ? customHeight : null,
    normalizeAudio,
    renderSettings,
    captionSegments: captionCues.map((c) => ({
      ...c,
      text: c.text.trim() || "...",
    })),
  });

  const handleSaveEdits = async () => {
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${initialCandidate.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildEditPayload()),
        }
      );
      const data = (await res.json()) as { error?: string; warnings?: string[] };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to save edits.");
      }
      setSaveMessage(
        data.warnings?.length
          ? `Saved (${data.warnings[0]})`
          : "Clip edits saved."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const handleRenderClip = async () => {
    setRendering(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${initialCandidate.id}/render`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ edit: buildEditPayload() }),
        }
      );
      const data = (await res.json()) as {
        reused?: boolean;
        renderOutput?: SerializedRenderOutput;
        error?: string;
      };
      if (!res.ok || !data.renderOutput) {
        throw new Error(data.error ?? "Failed to start render job.");
      }
      setRenders((prev) => {
        const filtered = prev.filter((r) => r.id !== data.renderOutput!.id);
        return [data.renderOutput!, ...filtered];
      });
      setSaveMessage(
        data.reused
          ? "Matching render output already exists or is in progress."
          : "Render queued! FFmpeg worker is generating your 9:16 MP4."
      );
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Render request failed.");
    } finally {
      setRendering(false);
    }
  };

  const resetCuesFromTranscript = () => {
    const rebuilt = transcriptSegments
      .filter((s) => s.endSec > startSec && s.startSec < endSec)
      .map((s, idx) => ({
        id: `cue-${Date.now()}-${idx}`,
        startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
        endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
        text: s.text,
      }));
    setCaptionCues(rebuilt);
  };

  return (
    <div className="space-y-5">
      {/* Top Studio Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href={`/projects/${project.id}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to {project.title}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              Clip Editor
            </h1>
            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300">
              <Sparkles className="h-3 w-3 text-violet-500" />
              Score {initialCandidate.score}/100 · AI Recommendation
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href={`/projects/${project.id}/renders`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Film className="h-3.5 w-3.5" />
            Render Outputs ({renders.length})
          </Link>

          <button
            type="button"
            onClick={handleSaveEdits}
            disabled={saving || rendering}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-900 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Edits
          </button>

          <button
            type="button"
            onClick={handleRenderClip}
            disabled={rendering || project.isDemoData || !sourceVideo}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rendering ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Film className="h-3.5 w-3.5" />
            )}
            Render {aspectRatio} MP4
          </button>
        </div>
      </div>

      {project.isDemoData && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <span>
            This is a metadata-only demo project. You can adjust timing and caption styles here, while real 9:16 MP4 rendering requires creating a project and uploading your own video file.
          </span>
        </div>
      )}

      {!project.isDemoData && sourceVideo && isPlaceholderCaptions && (
        <div
          data-testid="placeholder-captions-warning"
          className="flex items-start gap-2.5 rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div className="space-y-0.5">
            <div className="font-semibold">
              Placeholder Captions Active (No Speech-to-Text ASR Configured)
            </div>
            <p className="text-[11px] opacity-90">
              {initialTranscriptRuntime?.guidance ??
                "Transcript cues currently show dev-local audio-window placeholders, not spoken words. Configure GEMINI_API_KEY / OPENAI_API_KEY in .env or return to the Studio Transcript tab to import an .srt/.vtt file."}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {saveMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <Check className="h-4 w-4 shrink-0" />
          <span>{saveMessage}</span>
        </div>
      )}

      {/* Desktop-first 2-Column Studio */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Playable Video Preview + 9:16 Framing Overlay + Timeline */}
        <section className="space-y-4 lg:col-span-7">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 shadow-lg dark:border-slate-800">
            {((renderSettings.layoutMode ?? "single") === "blur_backdrop" ||
              (renderSettings.layoutMode ?? "single") === "subject_focus" ||
              ((renderSettings.layoutMode ?? "single") === "stream_split" &&
                Boolean(renderSettings.streamLayout))) &&
              sourceVideo?.playbackUrl && (
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 text-[11px]">
                  <span className="font-semibold text-emerald-300">
                    {(renderSettings.layoutMode ?? "single") === "stream_split"
                      ? "Stream Split Layout Active"
                      : (renderSettings.layoutMode ?? "single") === "subject_focus"
                        ? "Subject Focus Tracking Active"
                        : "Blur Backdrop Layout Active"}
                  </span>
                  <div className="flex items-center gap-1 rounded-lg bg-slate-950 p-0.5">
                    <button
                      type="button"
                      onClick={() => setPreviewMonitorMode("split")}
                      className={cn(
                        "rounded-md px-2 py-0.5 text-[10px] font-semibold",
                        previewMonitorMode === "split"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-white"
                      )}
                    >
                      {(renderSettings.layoutMode ?? "single") === "stream_split"
                        ? `${aspectRatio} Split Preview`
                        : `${aspectRatio} Live Preview`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMonitorMode("source")}
                      className={cn(
                        "rounded-md px-2 py-0.5 text-[10px] font-semibold",
                        previewMonitorMode === "source"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-white"
                      )}
                    >
                      Source Regions
                    </button>
                  </div>
                </div>
              )}

            <div className="relative mx-auto flex min-h-[300px] w-full items-center justify-center bg-black p-2">
              {sourceVideo?.playbackUrl ? (
                (() => {
                  const activeLayout = renderSettings.layoutMode ?? "single";
                  const sl = renderSettings.streamLayout;
                  const isCustomCanvasLayout =
                    activeLayout === "blur_backdrop" ||
                    (activeLayout === "subject_focus" && Boolean(sl)) ||
                    (activeLayout === "stream_split" && Boolean(sl));
                  const showSplitCanvas =
                    isCustomCanvasLayout && previewMonitorMode === "split";
                  const relClipSec = Math.max(0, playheadSec - startSec);
                  const dynamicGameX = sl
                    ? interpolateGameplayX(sl, relClipSec)
                    : 0.25;
                  const activeSubjectBox = findNearestSubjectBox(sl, relClipSec);

                  return (
                    <div
                      className={cn(
                        "relative w-full",
                        showSplitCanvas ? "flex justify-center" : "aspect-video"
                      )}
                    >
                      <video
                        ref={videoRef}
                        src={sourceVideo.playbackUrl}
                        preload="metadata"
                        playsInline
                        onLoadedMetadata={() => {
                          if (videoRef.current) {
                            videoRef.current.currentTime = startSec;
                          }
                        }}
                        onTimeUpdate={handleVideoTimeUpdate}
                        onPlay={() => setIsPlaying(true)}
                        onPause={() => setIsPlaying(false)}
                        className={cn(
                          showSplitCanvas
                            ? "pointer-events-none absolute inset-0 h-full w-full opacity-0"
                            : "h-full w-full object-contain"
                        )}
                      />

                      {showSplitCanvas ? (
                        <StreamSplitPreview
                          videoRef={videoRef}
                          sourceWidth={sourceVideo.width ?? 1280}
                          sourceHeight={sourceVideo.height ?? 720}
                          aspectRatio={aspectRatio}
                          cropMode={cropMode}
                          customCrop={{
                            x: customX,
                            y: customY,
                            w: customWidth,
                            h: customHeight,
                          }}
                          streamLayout={sl ?? null}
                          playheadSec={playheadSec}
                          clipStartSec={startSec}
                          isPlaying={isPlaying}
                          activeCue={activeCue}
                          captionTheme={captionTheme}
                          renderSettings={renderSettings}
                        />
                      ) : (activeLayout === "stream_split" ||
                          activeLayout === "subject_focus") &&
                        sl ? (
                        <div className="pointer-events-none absolute inset-0">
                          {activeLayout === "stream_split" && (
                            <div
                              data-testid="source-webcam-overlay"
                              style={{
                                left: `${(sl.webcamRect.x * 100).toFixed(2)}%`,
                                top: `${(sl.webcamRect.y * 100).toFixed(2)}%`,
                                width: `${(sl.webcamRect.width * 100).toFixed(2)}%`,
                                height: `${(sl.webcamRect.height * 100).toFixed(2)}%`,
                              }}
                              className="absolute border-2 border-emerald-400 bg-emerald-500/10"
                            >
                              <span className="inline-block bg-emerald-600/90 px-1 py-0.5 text-[9px] font-bold uppercase text-white">
                                Webcam → Top
                              </span>
                            </div>
                          )}
                          {activeSubjectBox && (
                            <div
                              data-testid="source-subject-overlay"
                              style={{
                                left: `${(activeSubjectBox.x * 100).toFixed(2)}%`,
                                top: `${(activeSubjectBox.y * 100).toFixed(2)}%`,
                                width: `${(activeSubjectBox.width * 100).toFixed(2)}%`,
                                height: `${(activeSubjectBox.height * 100).toFixed(2)}%`,
                              }}
                              className="absolute border-2 border-dashed border-amber-400 bg-amber-400/10 transition-all duration-150"
                            >
                              <span className="inline-block bg-amber-500/90 px-1 py-0.5 text-[8px] font-bold uppercase text-slate-950">
                                Subject
                              </span>
                            </div>
                          )}
                          <div
                            data-testid="source-gameplay-overlay"
                            style={{
                              left: `${(dynamicGameX * 100).toFixed(2)}%`,
                              top: `${(sl.gameplayRect.y * 100).toFixed(2)}%`,
                              width: `${(sl.gameplayRect.width * 100).toFixed(2)}%`,
                              height: `${(sl.gameplayRect.height * 100).toFixed(2)}%`,
                            }}
                            className="absolute flex flex-col justify-between border-2 border-indigo-400 bg-indigo-500/5 transition-all duration-150"
                          >
                            <span className="self-end bg-indigo-600/90 px-1 py-0.5 text-[9px] font-bold uppercase text-white">
                              {activeLayout === "stream_split"
                                ? "Gameplay → Bottom"
                                : "Subject Crop"}
                            </span>
                          </div>
                          <LiveCaptionOverlay
                            activeCue={activeCue}
                            playheadSec={playheadSec}
                            captionTheme={captionTheme}
                            renderSettings={renderSettings}
                          />
                        </div>
                      ) : (
                        <div className="pointer-events-none absolute inset-0">
                          <div
                            style={overlayBoxStyle}
                            className="absolute flex flex-col justify-between border-2 border-indigo-400 bg-indigo-500/5 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] transition-all duration-150"
                          >
                            <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-200">
                              <span>{aspectRatio} Output</span>
                              <span>{cropMode}</span>
                            </div>

                            <LiveCaptionOverlay
                              activeCue={activeCue}
                              playheadSec={playheadSec}
                              captionTheme={captionTheme}
                              renderSettings={renderSettings}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <div className="p-8 text-center text-xs text-slate-400">
                  No source video file attached (Metadata-only preview).
                </div>
              )}
            </div>

            {/* Playback & Timeline Scrubber Controls */}
            <div className="space-y-3 border-t border-slate-800 bg-slate-900/95 p-4 text-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!sourceVideo?.playbackUrl}
                    onClick={handleTogglePlay}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    {isPlaying ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {isPlaying ? "Pause" : "Play Clip"}
                  </button>

                  <button
                    type="button"
                    onClick={() => setLoopRange((v) => !v)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium",
                      loopRange
                        ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                        : "border-slate-700 text-slate-300 hover:bg-slate-800"
                    )}
                  >
                    <Repeat className="h-3.5 w-3.5" />
                    Loop
                  </button>
                </div>

                <div className="font-mono text-xs text-slate-300">
                  Playhead: {formatTimecode(playheadSec)} · Clip Duration:{" "}
                  <span
                    className={cn(
                      "font-bold",
                      clipDuration >= 15 && clipDuration <= 60
                        ? "text-emerald-400"
                        : "text-amber-300"
                    )}
                  >
                    {clipDuration.toFixed(1)}s
                  </span>
                </div>
              </div>

              {/* Dual Start/End Range Sliders */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-300">Start Time</span>
                    <button
                      type="button"
                      onClick={() => syncVideoRange(playheadSec, endSec)}
                      className="text-[11px] font-medium text-indigo-400 hover:text-indigo-300"
                    >
                      Set to playhead
                    </button>
                  </div>
                  <input
                    type="range"
                    aria-label="Clip start time slider"
                    min={0}
                    max={Math.max(0, endSec - 3)}
                    step={0.1}
                    value={startSec}
                    onChange={(e) => syncVideoRange(Number(e.target.value), endSec)}
                    className="w-full accent-indigo-500"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => syncVideoRange(startSec - 0.5, endSec)}
                      className="rounded border border-slate-700 px-2 py-1 font-mono text-[11px] hover:bg-slate-800"
                    >
                      -0.5s
                    </button>
                    <input
                      type="text"
                      aria-label="Start timestamp"
                      value={startInput}
                      onChange={(e) => setStartInput(e.target.value)}
                      onBlur={() => {
                        const parsed = parseTimecodeInput(startInput);
                        if (parsed !== null) syncVideoRange(parsed, endSec);
                        else setStartInput(formatTimecode(startSec));
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-center font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={() => syncVideoRange(startSec + 0.5, endSec)}
                      className="rounded border border-slate-700 px-2 py-1 font-mono text-[11px] hover:bg-slate-800"
                    >
                      +0.5s
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-300">End Time</span>
                    <button
                      type="button"
                      onClick={() => syncVideoRange(startSec, playheadSec)}
                      className="text-[11px] font-medium text-indigo-400 hover:text-indigo-300"
                    >
                      Set to playhead
                    </button>
                  </div>
                  <input
                    type="range"
                    aria-label="Clip end time slider"
                    min={Math.min(totalDuration, startSec + 3)}
                    max={totalDuration}
                    step={0.1}
                    value={endSec}
                    onChange={(e) => syncVideoRange(startSec, Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => syncVideoRange(startSec, endSec - 0.5)}
                      className="rounded border border-slate-700 px-2 py-1 font-mono text-[11px] hover:bg-slate-800"
                    >
                      -0.5s
                    </button>
                    <input
                      type="text"
                      aria-label="End timestamp"
                      value={endInput}
                      onChange={(e) => setEndInput(e.target.value)}
                      onBlur={() => {
                        const parsed = parseTimecodeInput(endInput);
                        if (parsed !== null) syncVideoRange(startSec, parsed);
                        else setEndInput(formatTimecode(endSec));
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-center font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={() => syncVideoRange(startSec, endSec + 0.5)}
                      className="rounded border border-slate-700 px-2 py-1 font-mono text-[11px] hover:bg-slate-800"
                    >
                      +0.5s
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Surrounding Transcript Context */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <h2 className="mb-2 text-sm font-bold text-slate-900 dark:text-white">
              Transcript Around Selected Range
            </h2>
            <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
              {surroundingSegments.map((seg) => {
                const inside = seg.endSec > startSec && seg.startSec < endSec;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => {
                      if (videoRef.current) {
                        videoRef.current.currentTime = seg.startSec;
                        setPlayheadSec(seg.startSec);
                      }
                    }}
                    className={cn(
                      "block w-full rounded-xl border p-2.5 text-left text-xs transition",
                      inside
                        ? "border-indigo-500/40 bg-indigo-500/10"
                        : "border-slate-100 bg-slate-50/70 opacity-75 hover:opacity-100 dark:border-slate-800 dark:bg-slate-900/50"
                    )}
                  >
                    <div className="mb-0.5 flex items-center justify-between font-mono text-[11px] text-indigo-600 dark:text-indigo-400">
                      <span>
                        {formatTimecode(seg.startSec)} – {formatTimecode(seg.endSec)}
                      </span>
                      <span>{inside ? "In clip" : "Context"}</span>
                    </div>
                    <p className="text-slate-800 dark:text-slate-200">{seg.text}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Right: Title, Caption Editor, Themes, Framing, Audio, Renders */}
        <aside className="space-y-4 lg:col-span-5">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div>
              <label
                htmlFor="clip-title-input"
                className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Clip Title
              </label>
              <input
                id="clip-title-input"
                type="text"
                value={titleText}
                onChange={(e) => setTitleText(e.target.value)}
                maxLength={140}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            {/* Aspect Ratio Selector */}
            <div>
              <span className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Output Aspect Ratio
              </span>
              <div className="grid grid-cols-4 gap-2">
                {ALLOWED_ASPECT_RATIOS.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => setAspectRatio(ratio)}
                    className={cn(
                      "rounded-lg border py-1.5 font-mono text-xs font-semibold transition",
                      aspectRatio === ratio
                        ? "border-indigo-500 bg-indigo-600 text-white"
                        : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    )}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            {/* Caption Theme Selector */}
            <div>
              <span className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Burned-In Caption Theme
              </span>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setCaptionTheme("CLEAN")}
                  className={cn(
                    "rounded-xl border p-2.5 text-left transition",
                    captionTheme === "CLEAN"
                      ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500"
                      : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
                  )}
                >
                  <div className="mb-1 inline-block rounded bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-white">
                    Clean
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Clean
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    Subtle dark pill
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCaptionTheme("BOLD")}
                  className={cn(
                    "rounded-xl border p-2.5 text-left transition",
                    captionTheme === "BOLD"
                      ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500"
                      : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
                  )}
                >
                  <div className="mb-1 inline-block rounded bg-slate-950 px-2 py-0.5 text-[10px] font-black uppercase text-amber-300">
                    BOLD
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Bold
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    High-contrast social
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCaptionTheme("WORD_BY_WORD")}
                  className={cn(
                    "rounded-xl border p-2.5 text-left transition",
                    captionTheme === "WORD_BY_WORD"
                      ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500"
                      : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
                  )}
                >
                  <div className="mb-1 inline-block rounded bg-slate-950 px-2 py-0.5 text-[10px] font-black uppercase text-indigo-300">
                    WORD <span className="text-amber-300">POP</span>
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Word-by-Word
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    Active word highlight
                  </div>
                </button>
              </div>

              <div className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
                <label>
                  <span className="mb-1 block text-slate-500">Position</span>
                  <select
                    aria-label="Caption position"
                    value={renderSettings.captionPosition}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionPosition: e.target.value as "bottom" | "center" | "top",
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="bottom">Bottom</option>
                    <option value="center">Center</option>
                    <option value="top">Top</option>
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-slate-500">Primary</span>
                  <input
                    type="color"
                    value={renderSettings.captionPrimaryColor}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionPrimaryColor: e.target.value,
                      })
                    }
                    className="h-7 w-full cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-slate-500">Highlight</span>
                  <input
                    type="color"
                    value={renderSettings.captionHighlightColor}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionHighlightColor: e.target.value,
                      })
                    }
                    className="h-7 w-full cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
                  />
                </label>
              </div>

              <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                  <input
                    type="checkbox"
                    aria-label="Show caption background box"
                    data-testid="editor-caption-bg-toggle"
                    checked={resolveShowCaptionBackground(
                      captionTheme,
                      renderSettings.showCaptionBackground
                    )}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        showCaptionBackground: e.target.checked,
                        captionPreset: e.target.checked
                          ? "clean_minimal"
                          : "no_background",
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                  <span>Bg Box</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                  <input
                    type="checkbox"
                    aria-label="1-3 word burst captions"
                    checked={Boolean(renderSettings.captionBurstMode)}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionBurstMode: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                  <span>Word Bursts</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                  <input
                    type="checkbox"
                    aria-label="Alternate accent caption colors"
                    checked={Boolean(renderSettings.captionAlternateColors)}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionAlternateColors: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                  <span>Alternate Colors</span>
                </label>
              </div>
            </div>

            {/* Reference Style Preset + Reset/Undo */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/50">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Reference Style Preset
                </span>
                <div className="flex items-center gap-1.5">
                  {styleUndoStack.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoStyle}
                      className="rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-200 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      Undo
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      handleRenderSettingsChange(resetAllVisualEffects(renderSettings))
                    }
                    className="rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-200 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Reset Effects
                  </button>
                </div>
              </div>
              <select
                aria-label="Reference Style Preset"
                value={renderSettings.referenceStyle ?? "none"}
                onChange={(e) => {
                  const styleId = e.target.value as ReferenceStyleId;
                  const applied = applyReferenceStyleToSettings(
                    renderSettings,
                    styleId,
                    renderSettings.layoutMode === "stream_split" ||
                      Boolean(
                        renderSettings.streamLayout?.detectionConfidence &&
                          renderSettings.streamLayout.detectionConfidence >= 0.45
                      )
                  );
                  setCaptionTheme(applied.captionTheme);
                  handleRenderSettingsChange(applied.renderSettings);
                  if ((applied.renderSettings.layoutMode ?? "single") !== "single") {
                    setPreviewMonitorMode("split");
                  }
                }}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                {REFERENCE_STYLES.map((id) => (
                  <option key={id} value={id}>
                    {REFERENCE_STYLE_PROFILES[id].label} ({REFERENCE_STYLE_PROFILES[id].badge})
                  </option>
                ))}
              </select>
            </div>

            {/* Layout Composition & Auto-Detect */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <LayoutGrid className="h-3.5 w-3.5 text-indigo-500" />
                  Layout Composition
                </span>
                {sourceVideo && !project.isDemoData && (
                  <button
                    type="button"
                    disabled={detectingLayout}
                    onClick={handleAutoDetectStreamLayout}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-300"
                  >
                    {detectingLayout ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    Auto-Detect Stream Layout
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: "single", label: "Single Frame" },
                    { id: "stream_split", label: "Stream Split (Cam + Game)" },
                    { id: "subject_focus", label: "Subject Focus" },
                    { id: "blur_backdrop", label: "Blur Backdrop" },
                  ] as Array<{ id: LayoutMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      handleRenderSettingsChange({
                        ...renderSettings,
                        layoutMode: opt.id,
                        streamLayout:
                          opt.id === "stream_split" || opt.id === "subject_focus"
                            ? (renderSettings.streamLayout ?? {
                                ...FALLBACK_STREAM_LAYOUT,
                              })
                            : renderSettings.streamLayout,
                        captionPosition:
                          opt.id === "stream_split" &&
                          renderSettings.captionPosition === "top"
                            ? "bottom"
                            : renderSettings.captionPosition,
                      });
                      if (opt.id !== "single") setPreviewMonitorMode("split");
                    }}
                    className={cn(
                      "rounded-lg border py-1.5 px-2 text-xs font-semibold transition",
                      (renderSettings.layoutMode ?? "single") === opt.id
                        ? "border-indigo-500 bg-indigo-600 text-white"
                        : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {streamLayoutNotice && (
                <p className="rounded bg-indigo-500/10 px-2.5 py-1.5 text-[11px] text-indigo-700 dark:text-indigo-300">
                  {streamLayoutNotice}
                </p>
              )}

              {renderSettings.streamLayout?.trackingMetrics &&
                renderSettings.streamLayout.trackingMetrics.evaluatedFrames > 0 && (
                  <div
                    data-testid="tracking-telemetry"
                    className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2 text-[10px] text-slate-700 dark:text-slate-300"
                  >
                    <div className="mb-1 flex items-center justify-between font-semibold text-emerald-700 dark:text-emerald-300">
                      <span>Subject Detection Telemetry</span>
                      <span className="font-mono text-[9px]">
                        {renderSettings.streamLayout.trackingMetrics.evaluatedFrames} frames
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[9px]">
                      <span>
                        Recall: {renderSettings.streamLayout.trackingMetrics.recallPct}%
                      </span>
                      <span>
                        95% Box-in-Crop:{" "}
                        {renderSettings.streamLayout.trackingMetrics.coverage95PctRate}%
                      </span>
                      <span>
                        Max Gap:{" "}
                        {renderSettings.streamLayout.trackingMetrics.maxTrackingGapSec}s
                      </span>
                      <span>
                        Cuts:{" "}
                        {renderSettings.streamLayout.trackingMetrics.sceneCutTimesSec.length}
                      </span>
                    </div>
                  </div>
                )}
            </div>

            {(renderSettings.layoutMode ?? "single") === "stream_split" ||
            (renderSettings.layoutMode ?? "single") === "subject_focus" ? (
              (() => {
                const isSplitLayout =
                  (renderSettings.layoutMode ?? "single") === "stream_split";
                const sl = renderSettings.streamLayout ?? FALLBACK_STREAM_LAYOUT;
                const updateSl = (patch: Partial<StreamLayoutConfig>) =>
                  setRenderSettings((s) => ({
                    ...s,
                    layoutMode: isSplitLayout ? "stream_split" : "subject_focus",
                    streamLayout: { ...sl, ...patch },
                  }));
                return (
                  <div className="space-y-3 rounded-xl border border-indigo-500/30 bg-slate-50 p-3 text-[11px] dark:bg-slate-900/60">
                    {isSplitLayout && (
                      <label className="block">
                        <div className="mb-1 flex justify-between font-semibold text-slate-700 dark:text-slate-200">
                          <span>Webcam Height Split</span>
                          <span className="font-mono text-indigo-500">
                            {Math.round((sl.splitRatio ?? 0.35) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Webcam height split ratio"
                          min={0.22}
                          max={0.5}
                          step={0.01}
                          value={sl.splitRatio ?? 0.35}
                          onChange={(e) =>
                            updateSl({ splitRatio: Number(e.target.value) })
                          }
                          className="w-full accent-indigo-500"
                        />
                      </label>
                    )}
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        Auto-track off-center subject
                      </span>
                      <input
                        type="checkbox"
                        checked={sl.autoTrackGameplay !== false}
                        onChange={(e) =>
                          updateSl({ autoTrackGameplay: e.target.checked })
                        }
                        className="h-4 w-4 rounded accent-indigo-600"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {isSplitLayout && (
                        <>
                          <label>
                            Cam X ({Math.round(sl.webcamRect.x * 100)}%)
                            <input
                              type="range"
                              aria-label="Webcam crop X"
                              min={0}
                              max={Math.max(0, 1 - sl.webcamRect.width)}
                              step={0.01}
                              value={sl.webcamRect.x}
                              onChange={(e) =>
                                updateSl({
                                  webcamRect: {
                                    ...sl.webcamRect,
                                    x: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-full accent-emerald-500"
                            />
                          </label>
                          <label>
                            Cam Y ({Math.round(sl.webcamRect.y * 100)}%)
                            <input
                              type="range"
                              aria-label="Webcam crop Y"
                              min={0}
                              max={Math.max(0, 1 - sl.webcamRect.height)}
                              step={0.01}
                              value={sl.webcamRect.y}
                              onChange={(e) =>
                                updateSl({
                                  webcamRect: {
                                    ...sl.webcamRect,
                                    y: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-full accent-emerald-500"
                            />
                          </label>
                        </>
                      )}
                      <label>
                        Game X ({Math.round(sl.gameplayRect.x * 100)}%)
                        <input
                          type="range"
                          aria-label="Gameplay crop X"
                          min={0}
                          max={Math.max(0, 1 - sl.gameplayRect.width)}
                          step={0.01}
                          value={sl.gameplayRect.x}
                          onChange={(e) =>
                            updateSl({
                              autoTrackGameplay: false,
                              gameplayRect: {
                                ...sl.gameplayRect,
                                x: Number(e.target.value),
                              },
                            })
                          }
                          className="w-full accent-indigo-500"
                        />
                      </label>
                      <label>
                        Game Width ({Math.round(sl.gameplayRect.width * 100)}%)
                        <input
                          type="range"
                          aria-label="Gameplay crop width"
                          min={0.25}
                          max={Math.min(1, 1 - sl.gameplayRect.x)}
                          step={0.01}
                          value={sl.gameplayRect.width}
                          onChange={(e) =>
                            updateSl({
                              gameplayRect: {
                                ...sl.gameplayRect,
                                width: Number(e.target.value),
                              },
                            })
                          }
                          className="w-full accent-indigo-500"
                        />
                      </label>
                    </div>
                  </div>
                );
              })()
            ) : (
            <div>
              <span className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                9:16 Portrait Framing
              </span>
              <div className="grid grid-cols-5 gap-1.5">
                {(["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"] as CropMode[]).map(
                  (mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setCropMode(mode)}
                      className={cn(
                        "rounded-lg border py-1.5 text-[11px] font-semibold transition",
                        cropMode === mode
                          ? "border-indigo-500 bg-indigo-600 text-white"
                          : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      )}
                    >
                      {mode === "AUTO"
                        ? "Auto"
                        : mode === "CENTER"
                          ? "Center"
                          : mode === "LEFT"
                            ? "Left"
                            : mode === "RIGHT"
                              ? "Right"
                              : "Custom"}
                    </button>
                  )
                )}
              </div>

              {cropMode === "CUSTOM" && (
                <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] dark:border-slate-800 dark:bg-slate-900/60">
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-400">
                      X Offset ({Math.round(customX * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, 1 - customWidth)}
                      step={0.01}
                      value={customX}
                      onChange={(e) => setCustomX(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-400">
                      Y Offset ({Math.round(customY * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, 1 - customHeight)}
                      step={0.01}
                      value={customY}
                      onChange={(e) => setCustomY(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-400">
                      Width ({Math.round(customWidth * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0.15}
                      max={Math.min(1, 1 - customX)}
                      step={0.01}
                      value={customWidth}
                      onChange={(e) => setCustomWidth(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-400">
                      Height ({Math.round(customHeight * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0.2}
                      max={Math.min(1, 1 - customY)}
                      step={0.01}
                      value={customHeight}
                      onChange={(e) => setCustomHeight(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                </div>
              )}
            </div>
            )}

            {/* Audio Normalization Toggle */}
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-indigo-500" />
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Conservative Audio Normalization
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Balances loudness to -16 LUFS during FFmpeg export
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={normalizeAudio}
                onChange={(e) => setNormalizeAudio(e.target.checked)}
                className="h-4 w-4 rounded border-slate-400 text-indigo-600 focus:ring-indigo-500"
              />
            </label>

            {/* Reference Motion, Optical Emphasis & Optional Branding */}
            <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Motion, Emphasis &amp; Branding
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label>
                  <span className="mb-1 block text-slate-500">Subject Emphasis</span>
                  <select
                    aria-label="Subject Emphasis"
                    value={renderSettings.subjectEmphasis ?? "none"}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        subjectEmphasis: e.target.value as SubjectEmphasisMode,
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {SUBJECT_EMPHASIS_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m === "none"
                          ? "None"
                          : m === "vignette_pop"
                            ? "Vignette Pop"
                            : "Crisp Contrast"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-slate-500">Output FPS</span>
                  <select
                    aria-label="Output frame rate"
                    value={renderSettings.outputFps ?? 30}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        outputFps: Number(e.target.value) === 60 ? 60 : 30,
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps (Ref)</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                  <input
                    type="checkbox"
                    aria-label="Punch-in zoom"
                    checked={Boolean(renderSettings.punchZoomEnabled)}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        punchZoomEnabled: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                  <span>Punch-In Zoom</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                  <input
                    type="checkbox"
                    aria-label="Impact flash on beats"
                    checked={Boolean(renderSettings.impactFlashEnabled)}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        impactFlashEnabled: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                  <span>Impact Flash</span>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label>
                  <span className="mb-1 block text-slate-500">Pacing Cadence</span>
                  <select
                    aria-label="Pacing cadence"
                    value={renderSettings.pacingCadence ?? "balanced"}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        pacingCadence: e.target.value as PacingCadence,
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {PACING_CADENCES.map((c) => (
                      <option key={c} value={c}>
                        {c === "fast"
                          ? "Fast Cut (Ref)"
                          : c === "balanced"
                            ? "Balanced"
                            : "Relaxed"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-slate-500">Custom Watermark</span>
                  <input
                    type="text"
                    aria-label="Custom watermark text"
                    value={renderSettings.watermarkText ?? ""}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        watermarkText: e.target.value.slice(0, 40),
                      })
                    }
                    placeholder="@YourHandle"
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px]">
                <select
                  aria-label="Watermark position"
                  value={renderSettings.watermarkPosition ?? "top-right"}
                  onChange={(e) =>
                    handleRenderSettingsChange({
                      ...renderSettings,
                      watermarkPosition: e.target.value as WatermarkPosition,
                    })
                  }
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {WATERMARK_POSITIONS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1">
                  <span className="text-slate-500">Font</span>
                  <input
                    type="range"
                    aria-label="Caption font scale"
                    min={0.75}
                    max={1.4}
                    step={0.02}
                    value={renderSettings.captionFontScale ?? 1}
                    onChange={(e) =>
                      handleRenderSettingsChange({
                        ...renderSettings,
                        captionFontScale: Number(e.target.value),
                      })
                    }
                    className="w-full accent-indigo-500"
                  />
                </label>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Note: Neural background removal/cutout is unavailable without local segmentation ML packages; optical vignette/contrast emphasis is applied instead.
              </p>
            </div>
          </div>

          {/* Caption Text Editor */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Editable Captions ({captionCues.length})
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={resetCuesFromTranscript}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-3 w-3" />
                  Sync from range
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setCaptionCues((prev) => [
                      ...prev,
                      {
                        id: `cue-${Date.now()}`,
                        startSec,
                        endSec: Math.min(endSec, startSec + 4),
                        text: "New caption line",
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white dark:bg-slate-100 dark:text-slate-900"
                >
                  <Plus className="h-3 w-3" />
                  Add cue
                </button>
              </div>
            </div>

            <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
              {captionCues.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No captions inside this range. Click &quot;Add cue&quot; or &quot;Sync from range&quot;.
                </div>
              ) : (
                captionCues.map((cue, idx) => (
                  <div
                    key={cue.id}
                    className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                        <input
                          type="number"
                          aria-label={`Cue ${idx + 1} start seconds`}
                          step={0.1}
                          min={0}
                          max={Math.max(0, cue.endSec - 0.1)}
                          value={cue.startSec}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val) || val >= cue.endSec) return;
                            setCaptionCues((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, startSec: Number(val.toFixed(2)) }
                                  : item
                              )
                            );
                          }}
                          className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-center font-mono text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                        <span>→</span>
                        <input
                          type="number"
                          aria-label={`Cue ${idx + 1} end seconds`}
                          step={0.1}
                          min={cue.startSec + 0.1}
                          max={totalDuration}
                          value={cue.endSec}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val) || val <= cue.startSec) return;
                            setCaptionCues((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, endSec: Number(val.toFixed(2)) }
                                  : item
                              )
                            );
                          }}
                          className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-center font-mono text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                        <span>s</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setCaptionCues((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove caption ${idx + 1}`}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={cue.text}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCaptionCues((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, text: val } : item
                          )
                        );
                      }}
                      className="w-full resize-none rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Recent Render Outputs for This Candidate */}
          {renders.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Clip Render Jobs
                </h2>
                <Link
                  href={`/projects/${project.id}/renders`}
                  className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  Open Renders View →
                </Link>
              </div>
              <div className="space-y-2">
                {renders.slice(0, 3).map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex items-center gap-2">
                      <StatusBadge label={r.uiStatusLabel} />
                      <span className="text-slate-600 dark:text-slate-300">
                        {r.captionTheme} · {r.cropMode}
                      </span>
                    </div>
                    {r.downloadUrl ? (
                      <a
                        href={r.downloadUrl}
                        className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                      >
                        Download MP4
                      </a>
                    ) : (
                      <span className="font-mono text-slate-500">{r.progress}%</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
