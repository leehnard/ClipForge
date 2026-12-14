"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  LayoutGrid,
  Loader2,
  Music,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import type { CaptionTheme, CropMode } from "@prisma/client";
import { resolveShowCaptionBackground } from "@/lib/captions/caption-presets";
import { cn, formatTimecode, parseTimecodeInput } from "@/lib/format";
import type {
  CaptionCueOverride,
  SerializedClipCandidate,
} from "@/lib/serializers";
import {
  ALLOWED_ASPECT_RATIOS,
  CAMERA_MOTION_PRESETS,
  COLOR_GRADE_PRESETS,
  PACING_CADENCES,
  REFERENCE_STYLES,
  SUBJECT_EMPHASIS_MODES,
  TRANSITION_STYLES,
  WATERMARK_POSITIONS,
  type AspectRatio,
  type CameraMotionPreset,
  type ColorGradePreset,
  type LayoutMode,
  type PacingCadence,
  type ReferenceStyleId,
  type RenderSettings,
  type StreamLayoutConfig,
  type SubjectEmphasisMode,
  type TransitionStyle,
  type WatermarkPosition,
} from "@/lib/validation/clip";
import {
  applyReferenceStyleToSettings,
  REFERENCE_STYLE_PROFILES,
  resetAllVisualEffects,
} from "@/lib/styles/reference-styles";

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

interface ClipPropertiesPanelProps {
  projectId: string;
  candidate: SerializedClipCandidate | null;
  totalDuration: number;
  playheadSec: number;
  isDemoData: boolean;
  hasSourceVideo: boolean;
  titleText: string;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  cropMode: CropMode;
  customX: number;
  customY: number;
  customWidth: number;
  customHeight: number;
  captionTheme: CaptionTheme;
  renderSettings: RenderSettings;
  normalizeAudio: boolean;
  captionCues: CaptionCueOverride[];
  saving: boolean;
  rendering: boolean;
  detectingLayout?: boolean;
  isPlaceholderTranscript?: boolean;
  streamLayoutNotice?: string | null;
  canUndoStyle?: boolean;
  onUndoStyle?: () => void;
  onChangeTitle: (v: string) => void;
  onRangeChange: (start: number, end: number) => void;
  onChangeAspectRatio: (v: AspectRatio) => void;
  onChangeCropMode: (v: CropMode) => void;
  onChangeCustomCrop: (next: {
    x: number;
    y: number;
    w: number;
    h: number;
  }) => void;
  onAutoDetectStreamLayout?: () => void;
  onChangeCaptionTheme: (v: CaptionTheme) => void;
  onChangeRenderSettings: (next: RenderSettings) => void;
  onChangeNormalizeAudio: (v: boolean) => void;
  onChangeCaptionCues: (cues: CaptionCueOverride[]) => void;
  onResetCuesFromTranscript: () => void;
  onSaveEdits: () => void;
  onApproveToggle: (status: "APPROVED" | "REJECTED" | "PROPOSED") => void;
  onRenderClip: () => void;
}

export function ClipPropertiesPanel({
  projectId,
  candidate,
  totalDuration,
  playheadSec,
  isDemoData,
  hasSourceVideo,
  titleText,
  startSec,
  endSec,
  aspectRatio,
  cropMode,
  customX,
  customY,
  customWidth,
  customHeight,
  captionTheme,
  renderSettings,
  normalizeAudio,
  captionCues,
  saving,
  rendering,
  detectingLayout = false,
  isPlaceholderTranscript = false,
  streamLayoutNotice = null,
  canUndoStyle = false,
  onUndoStyle,
  onChangeTitle,
  onRangeChange,
  onChangeAspectRatio,
  onChangeCropMode,
  onChangeCustomCrop,
  onAutoDetectStreamLayout,
  onChangeCaptionTheme,
  onChangeRenderSettings,
  onChangeNormalizeAudio,
  onChangeCaptionCues,
  onResetCuesFromTranscript,
  onSaveEdits,
  onApproveToggle,
  onRenderClip,
}: ClipPropertiesPanelProps) {
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [audioOpen, setAudioOpen] = useState(false);
  const [musicRightsChecked, setMusicRightsChecked] = useState(false);
  const [uploadingMusic, setUploadingMusic] = useState(false);
  const [musicError, setMusicError] = useState<string | null>(null);

  if (!candidate) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
        Select a candidate clip from the left panel or timeline to inspect and customize its boundaries, aspect ratio, captions, and audio settings.
      </div>
    );
  }

  const handleUploadMusic = async (file: File | null) => {
    if (!file) return;
    if (!musicRightsChecked) {
      setMusicError("Check the rights confirmation box before uploading audio.");
      return;
    }
    setUploadingMusic(true);
    setMusicError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("rightsConfirmed", "true");
      const res = await fetch(`/api/projects/${projectId}/audio/music`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as {
        storageKey?: string;
        filename?: string;
        error?: string;
      };
      if (!res.ok || !data.storageKey) {
        throw new Error(data.error ?? "Music upload failed.");
      }
      onChangeRenderSettings({
        ...renderSettings,
        backgroundMusicKey: data.storageKey,
        backgroundMusicName: data.filename ?? file.name,
      });
    } catch (err) {
      setMusicError(err instanceof Error ? err.message : "Music upload failed.");
    } finally {
      setUploadingMusic(false);
    }
  };

  const clipDuration = Math.max(0, Number((endSec - startSec).toFixed(2)));

  return (
    <div className="space-y-4 text-xs">
      {/* QC Status & Actions Header */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldCheck
              className={cn(
                "h-4 w-4",
                candidate.qcStatus === "FAILED"
                  ? "text-rose-500"
                  : "text-emerald-500"
              )}
            />
            <span className="font-semibold text-slate-900 dark:text-white">
              QC: {candidate.qcStatus ?? "PASSED"}
            </span>
          </div>
          <Link
            href={`/projects/${projectId}/clips/${candidate.id}`}
            className="text-[11px] font-semibold text-indigo-500 hover:underline"
          >
            Full Clip View →
          </Link>
        </div>
        {candidate.qcReport?.summary && (
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {candidate.qcReport.summary}
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              onApproveToggle(
                candidate.status === "APPROVED" ? "PROPOSED" : "APPROVED"
              )
            }
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold",
              candidate.status === "APPROVED" || candidate.status === "RENDERED"
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            )}
          >
            <Check className="h-3.5 w-3.5" />
            {candidate.status === "APPROVED" ? "Approved" : "Approve"}
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() =>
              onApproveToggle(
                candidate.status === "REJECTED" ? "PROPOSED" : "REJECTED"
              )
            }
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold",
              candidate.status === "REJECTED"
                ? "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            )}
          >
            <X className="h-3.5 w-3.5" />
            Reject
          </button>

          <button
            type="button"
            disabled={saving || rendering}
            onClick={onSaveEdits}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save
          </button>

          <button
            type="button"
            disabled={rendering || isDemoData || !hasSourceVideo}
            onClick={onRenderClip}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rendering ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Film className="h-3.5 w-3.5" />
            )}
            Render {aspectRatio}
          </button>
        </div>
      </div>

      {/* Title */}
      <div>
        <label
          htmlFor="studio-clip-title"
          className="mb-1 block font-semibold text-slate-700 dark:text-slate-300"
        >
          Clip Title
        </label>
        <input
          id="studio-clip-title"
          type="text"
          value={titleText}
          onChange={(e) => onChangeTitle(e.target.value)}
          maxLength={140}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        />
      </div>

      {/* Trim Boundaries */}
      <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            Boundaries ({clipDuration.toFixed(1)}s)
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            Playhead {formatTimecode(playheadSec)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-slate-500">Start</span>
              <button
                type="button"
                onClick={() => onRangeChange(playheadSec, endSec)}
                className="text-indigo-500 hover:underline"
              >
                Use playhead
              </button>
            </div>
            <input
              type="text"
              aria-label="Clip start time"
              defaultValue={formatTimecode(startSec)}
              key={`start-${startSec}`}
              onBlur={(e) => {
                const parsed = parseTimecodeInput(e.target.value);
                if (parsed !== null) onRangeChange(parsed, endSec);
              }}
              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-center font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="mt-1 flex justify-between gap-1">
              <button
                type="button"
                onClick={() => onRangeChange(startSec - 0.5, endSec)}
                className="flex-1 rounded border border-slate-300 py-0.5 font-mono text-[10px] dark:border-slate-700"
              >
                -0.5s
              </button>
              <button
                type="button"
                onClick={() => onRangeChange(startSec + 0.5, endSec)}
                className="flex-1 rounded border border-slate-300 py-0.5 font-mono text-[10px] dark:border-slate-700"
              >
                +0.5s
              </button>
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-slate-500">End</span>
              <button
                type="button"
                onClick={() => onRangeChange(startSec, playheadSec)}
                className="text-indigo-500 hover:underline"
              >
                Use playhead
              </button>
            </div>
            <input
              type="text"
              aria-label="Clip end time"
              defaultValue={formatTimecode(endSec)}
              key={`end-${endSec}`}
              onBlur={(e) => {
                const parsed = parseTimecodeInput(e.target.value);
                if (parsed !== null) onRangeChange(startSec, parsed);
              }}
              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-center font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="mt-1 flex justify-between gap-1">
              <button
                type="button"
                onClick={() => onRangeChange(startSec, endSec - 0.5)}
                className="flex-1 rounded border border-slate-300 py-0.5 font-mono text-[10px] dark:border-slate-700"
              >
                -0.5s
              </button>
              <button
                type="button"
                onClick={() => onRangeChange(startSec, Math.min(totalDuration, endSec + 0.5))}
                className="flex-1 rounded border border-slate-300 py-0.5 font-mono text-[10px] dark:border-slate-700"
              >
                +0.5s
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Aspect Ratio & Framing */}
      <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        <div>
          <span className="mb-1.5 block font-semibold text-slate-700 dark:text-slate-300">
            Aspect Ratio
          </span>
          <div className="grid grid-cols-4 gap-1.5">
            {ALLOWED_ASPECT_RATIOS.map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => onChangeAspectRatio(ratio)}
                className={cn(
                  "rounded-lg border py-1 font-mono text-[11px] font-semibold transition",
                  aspectRatio === ratio
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                )}
              >
                {ratio}
              </button>
            ))}
          </div>
        </div>

        {/* Reference Style Preset + Reset/Undo */}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-900/50">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Reference Style Preset
            </span>
            <div className="flex items-center gap-1">
              {onUndoStyle && canUndoStyle && (
                <button
                  type="button"
                  onClick={onUndoStyle}
                  className="rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-200 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Undo
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onChangeRenderSettings(resetAllVisualEffects(renderSettings))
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
              onChangeCaptionTheme(applied.captionTheme);
              onChangeRenderSettings(applied.renderSettings);
            }}
            className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          >
            {REFERENCE_STYLES.map((id) => (
              <option key={id} value={id}>
                {REFERENCE_STYLE_PROFILES[id].label} ({REFERENCE_STYLE_PROFILES[id].badge})
              </option>
            ))}
          </select>

          {(() => {
            const prof =
              REFERENCE_STYLE_PROFILES[renderSettings.referenceStyle ?? "none"];
            return (
              prof &&
              prof.id !== "none" && (
                <p className="text-[10px] leading-snug text-slate-500 dark:text-slate-400">
                  {prof.summary} Guides pacing, framing &amp; styling on your own footage only.
                </p>
              )
            );
          })()}
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300">
              <LayoutGrid className="h-3.5 w-3.5 text-indigo-500" />
              Layout Composition
            </span>
            {onAutoDetectStreamLayout && hasSourceVideo && !isDemoData && (
              <button
                type="button"
                disabled={detectingLayout}
                onClick={onAutoDetectStreamLayout}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-300"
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

          <div className="grid grid-cols-2 gap-1.5">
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
                onClick={() =>
                  onChangeRenderSettings({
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
                  })
                }
                className={cn(
                  "rounded-lg border py-1.5 px-2 text-[10px] font-semibold transition",
                  (renderSettings.layoutMode ?? "single") === opt.id
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {streamLayoutNotice && (
            <p className="mt-1.5 rounded bg-indigo-500/10 px-2 py-1 text-[10px] text-indigo-700 dark:text-indigo-300">
              {streamLayoutNotice}
            </p>
          )}

          {renderSettings.streamLayout?.trackingMetrics &&
            renderSettings.streamLayout.trackingMetrics.evaluatedFrames > 0 && (
              <div
                data-testid="tracking-telemetry"
                className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2 text-[10px] text-slate-700 dark:text-slate-300"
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
                    Avg Conf:{" "}
                    {(
                      renderSettings.streamLayout.trackingMetrics.avgConfidence * 100
                    ).toFixed(0)}
                    %
                  </span>
                  <span>
                    Max Gap:{" "}
                    {renderSettings.streamLayout.trackingMetrics.maxTrackingGapSec}s
                  </span>
                  <span>
                    Scene Cuts:{" "}
                    {renderSettings.streamLayout.trackingMetrics.sceneCutTimesSec.length}
                  </span>
                  <span>
                    Peaks:{" "}
                    {
                      renderSettings.streamLayout.trackingMetrics.reactionPeakTimesSec
                        .length
                    }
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
              onChangeRenderSettings({
                ...renderSettings,
                layoutMode: isSplitLayout ? "stream_split" : "subject_focus",
                streamLayout: { ...sl, ...patch },
              });
            return (
              <div className="space-y-2.5 rounded-lg border border-indigo-500/30 bg-slate-50 p-2.5 text-[10px] dark:bg-slate-900/70">
                {isSplitLayout && (
                  <label className="block">
                    <div className="mb-1 flex justify-between font-semibold text-slate-700 dark:text-slate-200">
                      <span>Webcam Height Split (Upper Section)</span>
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

                <label className="flex cursor-pointer items-center justify-between gap-2 rounded border border-slate-200 bg-white/80 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Auto-track off-center subject{" "}
                    {sl.gameplayTrack && sl.gameplayTrack.length >= 2 && (
                      <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-600 dark:text-emerald-300">
                        {sl.gameplayTrack.length} keyframes
                      </span>
                    )}
                  </span>
                  <input
                    type="checkbox"
                    checked={sl.autoTrackGameplay !== false}
                    onChange={(e) =>
                      updateSl({ autoTrackGameplay: e.target.checked })
                    }
                    className="h-3.5 w-3.5 rounded accent-indigo-600"
                  />
                </label>

                {isSplitLayout && (
                  <div className="space-y-1">
                    <div className="font-semibold text-emerald-600 dark:text-emerald-300">
                      Webcam Crop (Upper Panel)
                    </div>
                  <div className="grid grid-cols-2 gap-1.5">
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
                    <label>
                      Cam Width ({Math.round(sl.webcamRect.width * 100)}%)
                      <input
                        type="range"
                        aria-label="Webcam crop width"
                        min={0.08}
                        max={Math.min(0.65, 1 - sl.webcamRect.x)}
                        step={0.01}
                        value={sl.webcamRect.width}
                        onChange={(e) =>
                          updateSl({
                            webcamRect: {
                              ...sl.webcamRect,
                              width: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-emerald-500"
                      />
                    </label>
                    <label>
                      Cam Height ({Math.round(sl.webcamRect.height * 100)}%)
                      <input
                        type="range"
                        aria-label="Webcam crop height"
                        min={0.1}
                        max={Math.min(0.7, 1 - sl.webcamRect.y)}
                        step={0.01}
                        value={sl.webcamRect.height}
                        onChange={(e) =>
                          updateSl({
                            webcamRect: {
                              ...sl.webcamRect,
                              height: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-emerald-500"
                      />
                    </label>
                  </div>
                </div>
                )}

                <div className="space-y-1">
                  <div className="font-semibold text-indigo-600 dark:text-indigo-300">
                    Gameplay Crop (Lower Panel)
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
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
                    <label>
                      Game Y ({Math.round(sl.gameplayRect.y * 100)}%)
                      <input
                        type="range"
                        aria-label="Gameplay crop Y"
                        min={0}
                        max={Math.max(0, 1 - sl.gameplayRect.height)}
                        step={0.01}
                        value={sl.gameplayRect.y}
                        onChange={(e) =>
                          updateSl({
                            gameplayRect: {
                              ...sl.gameplayRect,
                              y: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-500"
                      />
                    </label>
                    <label>
                      Game Height ({Math.round(sl.gameplayRect.height * 100)}%)
                      <input
                        type="range"
                        aria-label="Gameplay crop height"
                        min={0.35}
                        max={Math.min(1, 1 - sl.gameplayRect.y)}
                        step={0.01}
                        value={sl.gameplayRect.height}
                        onChange={(e) =>
                          updateSl({
                            gameplayRect: {
                              ...sl.gameplayRect,
                              height: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-500"
                      />
                    </label>
                  </div>
                </div>
              </div>
            );
          })()
        ) : (
        <div>
          <span className="mb-1.5 block font-semibold text-slate-700 dark:text-slate-300">
            Crop / Framing
          </span>
          <div className="grid grid-cols-5 gap-1">
            {(["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"] as CropMode[]).map(
              (mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeCropMode(mode)}
                  className={cn(
                    "rounded-md border py-1 text-[10px] font-semibold transition",
                    cropMode === mode
                      ? "border-indigo-500 bg-indigo-600 text-white"
                      : "border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-300"
                  )}
                >
                  {mode}
                </button>
              )
            )}
          </div>

          {cropMode === "CUSTOM" && (
            <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2 text-[10px] dark:bg-slate-900">
              <label>
                X ({Math.round(customX * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, 1 - customWidth)}
                  step={0.01}
                  value={customX}
                  onChange={(e) =>
                    onChangeCustomCrop({
                      x: Number(e.target.value),
                      y: customY,
                      w: customWidth,
                      h: customHeight,
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                Y ({Math.round(customY * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, 1 - customHeight)}
                  step={0.01}
                  value={customY}
                  onChange={(e) =>
                    onChangeCustomCrop({
                      x: customX,
                      y: Number(e.target.value),
                      w: customWidth,
                      h: customHeight,
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                Width ({Math.round(customWidth * 100)}%)
                <input
                  type="range"
                  min={0.15}
                  max={Math.min(1, 1 - customX)}
                  step={0.01}
                  value={customWidth}
                  onChange={(e) =>
                    onChangeCustomCrop({
                      x: customX,
                      y: customY,
                      w: Number(e.target.value),
                      h: customHeight,
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                Height ({Math.round(customHeight * 100)}%)
                <input
                  type="range"
                  min={0.2}
                  max={Math.min(1, 1 - customY)}
                  step={0.01}
                  value={customHeight}
                  onChange={(e) =>
                    onChangeCustomCrop({
                      x: customX,
                      y: customY,
                      w: customWidth,
                      h: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Caption Styling */}
      <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            Caption Style & Position
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] font-medium text-slate-500 dark:text-slate-300">
            <input
              type="checkbox"
              aria-label="Show caption background box"
              data-testid="properties-caption-bg-toggle"
              checked={resolveShowCaptionBackground(
                captionTheme,
                renderSettings.showCaptionBackground
              )}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  showCaptionBackground: e.target.checked,
                  captionPreset: e.target.checked ? "clean_minimal" : "no_background",
                })
              }
              className="h-3.5 w-3.5 rounded accent-indigo-600"
            />
            Show Bg Box
          </label>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: "CLEAN", label: "Clean" },
              { id: "BOLD", label: "Bold" },
              { id: "WORD_BY_WORD", label: "Word-by-Word" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeCaptionTheme(opt.id)}
              className={cn(
                "rounded-lg border py-1.5 text-[11px] font-semibold",
                captionTheme === opt.id
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-300"
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <label className="text-[11px]">
            <span className="mb-1 block text-slate-500">Position</span>
            <select
              value={renderSettings.captionPosition}
              onChange={(e) =>
                onChangeRenderSettings({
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

          <label className="text-[11px]">
            <span className="mb-1 block text-slate-500">Text Color</span>
            <input
              type="color"
              value={renderSettings.captionPrimaryColor}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionPrimaryColor: e.target.value,
                })
              }
              className="h-7 w-full cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
            />
          </label>

          <label className="text-[11px]">
            <span className="mb-1 block text-slate-500">Highlight</span>
            <input
              type="color"
              value={renderSettings.captionHighlightColor}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionHighlightColor: e.target.value,
                })
              }
              className="h-7 w-full cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
            />
          </label>
        </div>

        <label className="block text-[11px]">
          <span className="mb-1 block text-slate-500">
            Emphasis Keywords (comma-separated)
          </span>
          <input
            type="text"
            value={renderSettings.emphasisWords.join(", ")}
            onChange={(e) =>
              onChangeRenderSettings({
                ...renderSettings,
                emphasisWords: e.target.value
                  .split(",")
                  .map((w) => w.trim())
                  .filter(Boolean)
                  .slice(0, 40),
              })
            }
            placeholder="hook, workflow, clarity"
            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
        </label>

        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <label>
            <span className="mb-0.5 flex justify-between text-slate-500">
              <span>Font Scale</span>
              <span className="font-mono">{(renderSettings.captionFontScale ?? 1).toFixed(2)}x</span>
            </span>
            <input
              type="range"
              aria-label="Caption font scale"
              min={0.75}
              max={1.4}
              step={0.02}
              value={renderSettings.captionFontScale ?? 1}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionFontScale: Number(e.target.value),
                })
              }
              className="w-full accent-indigo-500"
            />
          </label>
          <label>
            <span className="mb-0.5 flex justify-between text-slate-500">
              <span>Outline</span>
              <span className="font-mono">{renderSettings.captionOutlineWidth ?? 6}px</span>
            </span>
            <input
              type="range"
              aria-label="Caption outline width"
              min={2}
              max={10}
              step={1}
              value={renderSettings.captionOutlineWidth ?? 6}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionOutlineWidth: Number(e.target.value),
                })
              }
              className="w-full accent-indigo-500"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
            <input
              type="checkbox"
              aria-label="1-3 word burst captions"
              checked={Boolean(renderSettings.captionBurstMode)}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionBurstMode: e.target.checked,
                })
              }
              className="h-3.5 w-3.5 rounded accent-indigo-600"
            />
            <span>1–3 Word Bursts</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
            <input
              type="checkbox"
              aria-label="Alternate accent caption colors"
              checked={Boolean(renderSettings.captionAlternateColors)}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionAlternateColors: e.target.checked,
                })
              }
              className="h-3.5 w-3.5 rounded accent-indigo-600"
            />
            <span>Alternate Colors</span>
          </label>
        </div>

        <label className="block text-[10px]">
          <div className="mb-0.5 flex justify-between text-slate-500">
            <span>Safe-Area Inset</span>
            <span className="font-mono">{renderSettings.captionSafeAreaInsetPct ?? 5}%</span>
          </div>
          <input
            type="range"
            aria-label="Caption safe area inset"
            min={5}
            max={12}
            step={1}
            value={renderSettings.captionSafeAreaInsetPct ?? 5}
            onChange={(e) =>
              onChangeRenderSettings({
                ...renderSettings,
                captionSafeAreaInsetPct: Number(e.target.value),
              })
            }
            className="w-full accent-indigo-500"
          />
        </label>
      </div>

      {/* Reference-Inspired Visual Effects, Pacing & Branding */}
      <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        <span className="block font-semibold text-slate-700 dark:text-slate-300">
          Motion, Emphasis &amp; Branding
        </span>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <label>
            <span className="mb-1 block text-slate-500">Subject Emphasis</span>
            <select
              aria-label="Subject Emphasis"
              value={renderSettings.subjectEmphasis ?? "none"}
              onChange={(e) =>
                onChangeRenderSettings({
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
            <span className="mb-1 block text-slate-500">Output Frame Rate</span>
            <select
              aria-label="Output frame rate"
              value={renderSettings.outputFps ?? 30}
              onChange={(e) =>
                onChangeRenderSettings({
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

        <p className="text-[9px] leading-snug text-slate-500 dark:text-slate-400">
          Note: Optical emphasis uses FFmpeg vignette/contrast; neural background removal/cutout is not installed in this runtime.
        </p>

        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
            <input
              type="checkbox"
              aria-label="Punch-in zoom"
              checked={Boolean(renderSettings.punchZoomEnabled)}
              onChange={(e) =>
                onChangeRenderSettings({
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
                onChangeRenderSettings({
                  ...renderSettings,
                  impactFlashEnabled: e.target.checked,
                })
              }
              className="h-3.5 w-3.5 rounded accent-indigo-600"
            />
            <span>Impact Flash</span>
          </label>
        </div>

        {renderSettings.punchZoomEnabled && (
          <label className="block text-[10px]">
            <div className="mb-0.5 flex justify-between text-slate-500">
              <span>Punch Zoom Intensity</span>
              <span className="font-mono">
                {(renderSettings.punchZoomIntensity ?? 1.1).toFixed(2)}x
              </span>
            </div>
            <input
              type="range"
              aria-label="Punch zoom intensity"
              min={1.04}
              max={1.2}
              step={0.02}
              value={renderSettings.punchZoomIntensity ?? 1.1}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  punchZoomIntensity: Number(e.target.value),
                })
              }
              className="w-full accent-indigo-500"
            />
          </label>
        )}

        <label className="block text-[11px]">
          <span className="mb-1 block text-slate-500">Pacing Cadence</span>
          <select
            aria-label="Pacing cadence"
            value={renderSettings.pacingCadence ?? "balanced"}
            onChange={(e) =>
              onChangeRenderSettings({
                ...renderSettings,
                pacingCadence: e.target.value as PacingCadence,
              })
            }
            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          >
            {PACING_CADENCES.map((c) => (
              <option key={c} value={c}>
                {c === "fast"
                  ? "Fast Cut (Ref-style)"
                  : c === "balanced"
                    ? "Balanced"
                    : "Relaxed"}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
          <div className="text-[10px] font-semibold text-slate-600 dark:text-slate-300">
            Optional User Branding (Never copied from reference)
          </div>
          <input
            type="text"
            aria-label="Custom watermark text"
            value={renderSettings.watermarkText ?? ""}
            onChange={(e) =>
              onChangeRenderSettings({
                ...renderSettings,
                watermarkText: e.target.value.slice(0, 40),
              })
            }
            placeholder="Your @handle or channel watermark (optional)"
            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <select
              aria-label="Watermark position"
              value={renderSettings.watermarkPosition ?? "top-right"}
              onChange={(e) =>
                onChangeRenderSettings({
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
              <span className="text-slate-500">Alpha</span>
              <input
                type="range"
                aria-label="Watermark opacity"
                min={0.2}
                max={0.85}
                step={0.05}
                value={renderSettings.watermarkOpacity ?? 0.55}
                onChange={(e) =>
                  onChangeRenderSettings({
                    ...renderSettings,
                    watermarkOpacity: Number(e.target.value),
                  })
                }
                className="w-full accent-indigo-500"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Collapsible Visual, Motion & Speed Effects Drawer */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800">
        <button
          type="button"
          data-testid="effects-drawer-toggle"
          onClick={() => setEffectsOpen((v) => !v)}
          className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200"
        >
          <span className="flex items-center gap-1.5">
            <Wand2 className="h-3.5 w-3.5 text-indigo-500" />
            Motion, Speed, Grading & Transitions
          </span>
          {effectsOpen ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>

        {effectsOpen && (
          <div className="space-y-2.5 border-t border-slate-200 p-3 text-[11px] dark:border-slate-800">
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1 block text-slate-500">Camera Motion</span>
                <select
                  data-testid="camera-motion-select"
                  value={renderSettings.cameraMotion ?? "none"}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      cameraMotion: e.target.value as CameraMotionPreset,
                      punchZoomEnabled:
                        e.target.value === "punch_zoom"
                          ? true
                          : e.target.value === "none"
                            ? false
                            : renderSettings.punchZoomEnabled,
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {CAMERA_MOTION_PRESETS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span className="mb-1 block text-slate-500">Playback Speed</span>
                <select
                  data-testid="playback-speed-select"
                  value={String(renderSettings.playbackSpeed ?? 1)}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      playbackSpeed: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="0.5">0.5x Slow-Mo</option>
                  <option value="0.75">0.75x Slow</option>
                  <option value="1">1.0x Normal</option>
                  <option value="1.25">1.25x Fast</option>
                  <option value="1.5">1.5x Hyper</option>
                  <option value="2">2.0x Turbo</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1 block text-slate-500">Color Grade</span>
                <select
                  data-testid="color-grade-select"
                  value={renderSettings.colorGradePreset ?? "none"}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      colorGradePreset: e.target.value as ColorGradePreset,
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {COLOR_GRADE_PRESETS.map((g) => (
                    <option key={g} value={g}>
                      {g.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span className="mb-1 block text-slate-500">Transition Style</span>
                <select
                  data-testid="transition-style-select"
                  value={renderSettings.transitionStyle ?? "cut"}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      transitionStyle: e.target.value as TransitionStyle,
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {TRANSITION_STYLES.map((t) => (
                    <option key={t} value={t}>
                      {t.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Contrast</span>
                  <span className="font-mono">
                    {(renderSettings.contrast ?? 1).toFixed(2)}
                  </span>
                </span>
                <input
                  type="range"
                  min={0.75}
                  max={1.4}
                  step={0.05}
                  value={renderSettings.contrast ?? 1}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      contrast: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Saturation</span>
                  <span className="font-mono">
                    {(renderSettings.saturation ?? 1).toFixed(2)}
                  </span>
                </span>
                <input
                  type="range"
                  min={0.2}
                  max={1.8}
                  step={0.05}
                  value={renderSettings.saturation ?? 1}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      saturation: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Vignette</span>
                  <span className="font-mono">
                    {Math.round((renderSettings.vignetteStrength ?? 0) * 100)}%
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={renderSettings.vignetteStrength ?? 0}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      vignetteStrength: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Film Grain</span>
                  <span className="font-mono">
                    {Math.round((renderSettings.filmGrainStrength ?? 0) * 100)}%
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={renderSettings.filmGrainStrength ?? 0}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      filmGrainStrength: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={Boolean(renderSettings.motionBlurEnabled)}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      motionBlurEnabled: e.target.checked,
                    })
                  }
                  className="accent-indigo-600"
                />
                <span className="text-slate-600 dark:text-slate-300">
                  Motion Blur (tmix)
                </span>
              </label>

              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="Transition In"
                  value={renderSettings.transitionIn}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      transitionIn: e.target.value as "none" | "fade",
                    })
                  }
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="none">In: Cut</option>
                  <option value="fade">In: Fade</option>
                </select>
                <select
                  aria-label="Transition Out"
                  value={renderSettings.transitionOut}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      transitionOut: e.target.value as "none" | "fade",
                    })
                  }
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="none">Out: Cut</option>
                  <option value="fade">Out: Fade</option>
                </select>
              </div>
            </div>

            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-800 dark:text-amber-200">
              Proposed / Deferred ML effects: neural background removal & glowing pixel subject cutout require rembg/MediaPipe models not present in this runtime.
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Audio Clarity & Music Mix Drawer */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between px-3 py-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={normalizeAudio}
              onChange={(e) => onChangeNormalizeAudio(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-400 text-indigo-600"
            />
            <Volume2 className="h-3.5 w-3.5 text-indigo-500" />
            Normalize Audio (-16 LUFS)
          </label>
          <button
            type="button"
            data-testid="audio-drawer-toggle"
            onClick={() => setAudioOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-indigo-500 hover:bg-indigo-500/10"
          >
            <Music className="h-3 w-3" />
            {audioOpen ? "Hide Audio & Music" : "Audio & Music"}
          </button>
        </div>

        {audioOpen && (
          <div className="space-y-2.5 border-t border-slate-200 p-3 text-[11px] dark:border-slate-800">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                <input
                  type="checkbox"
                  checked={Boolean(renderSettings.noiseReduction)}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      noiseReduction: e.target.checked,
                    })
                  }
                  className="accent-indigo-600"
                />
                <span>Noise Reduction</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 px-2 py-1 dark:border-slate-800">
                <input
                  type="checkbox"
                  checked={Boolean(renderSettings.voiceEnhancement)}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      voiceEnhancement: e.target.checked,
                    })
                  }
                  className="accent-indigo-600"
                />
                <span>Voice Clarity EQ</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Audio Fade In</span>
                  <span className="font-mono">
                    {(renderSettings.audioFadeInSec ?? 0).toFixed(1)}s
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={renderSettings.audioFadeInSec ?? 0}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      audioFadeInSec: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
              <label>
                <span className="mb-0.5 flex justify-between text-slate-500">
                  <span>Audio Fade Out</span>
                  <span className="font-mono">
                    {(renderSettings.audioFadeOutSec ?? 0).toFixed(1)}s
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={renderSettings.audioFadeOutSec ?? 0}
                  onChange={(e) =>
                    onChangeRenderSettings({
                      ...renderSettings,
                      audioFadeOutSec: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>
            </div>

            <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Background Music (Your Own Rights-Cleared Track)
              </div>
              {renderSettings.backgroundMusicKey ? (
                <div className="space-y-2 rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-emerald-700 dark:text-emerald-200">
                      {renderSettings.backgroundMusicName ?? "Uploaded track"}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeRenderSettings({
                          ...renderSettings,
                          backgroundMusicKey: null,
                          backgroundMusicName: null,
                        })
                      }
                      className="text-[10px] font-semibold text-rose-500 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                  <label className="block">
                    <span className="mb-0.5 flex justify-between text-slate-500">
                      <span>Music Volume</span>
                      <span className="font-mono">
                        {Math.round((renderSettings.musicVolume ?? 0.25) * 100)}%
                      </span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={renderSettings.musicVolume ?? 0.25}
                      onChange={(e) =>
                        onChangeRenderSettings({
                          ...renderSettings,
                          musicVolume: Number(e.target.value),
                        })
                      }
                      className="w-full accent-indigo-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={renderSettings.musicDucking ?? true}
                      onChange={(e) =>
                        onChangeRenderSettings({
                          ...renderSettings,
                          musicDucking: e.target.checked,
                        })
                      }
                      className="accent-indigo-600"
                    />
                    <span>Auto-duck music under speech</span>
                  </label>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="flex cursor-pointer items-start gap-1.5 text-[10px] text-slate-500">
                    <input
                      type="checkbox"
                      checked={musicRightsChecked}
                      onChange={(e) => setMusicRightsChecked(e.target.checked)}
                      className="mt-0.5 accent-indigo-600"
                    />
                    <span>
                      I confirm I own commercial/creator rights or license for the uploaded audio track.
                    </span>
                  </label>
                  <input
                    type="file"
                    accept=".mp3,.wav,.m4a,.aac,audio/*"
                    disabled={uploadingMusic}
                    onChange={(e) => void handleUploadMusic(e.target.files?.[0] ?? null)}
                    className="block w-full text-[10px] text-slate-500 file:mr-2 file:rounded file:border-0 file:bg-indigo-600 file:px-2 file:py-1 file:text-[10px] file:font-semibold file:text-white"
                  />
                  {uploadingMusic && (
                    <span className="text-[10px] text-indigo-400">Uploading & probing audio…</span>
                  )}
                  {musicError && (
                    <span className="text-[10px] text-rose-500">{musicError}</span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Editable Caption Cues */}
      <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        {isPlaceholderTranscript && (
          <div className="mb-2 flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[10px] text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span>
              Placeholder timing markers shown below (no speech ASR key configured). Open the Transcript tab to generate real captions or import an .srt/.vtt file.
            </span>
          </div>
        )}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            Captions ({captionCues.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onResetCuesFromTranscript}
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-[10px] font-medium dark:border-slate-700"
            >
              <RotateCcw className="h-3 w-3" />
              Sync
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeCaptionCues([
                  ...captionCues,
                  {
                    id: `cue-${Date.now()}`,
                    startSec,
                    endSec: Math.min(endSec, startSec + 4),
                    text: "New caption line",
                  },
                ])
              }
              className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-slate-100 dark:text-slate-900"
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>
        </div>

        <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
          {captionCues.map((cue, idx) => (
            <div
              key={cue.id}
              className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-900/60"
            >
              <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-indigo-500">
                <div className="flex items-center gap-1">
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
                      onChangeCaptionCues(
                        captionCues.map((c, i) =>
                          i === idx ? { ...c, startSec: Number(val.toFixed(2)) } : c
                        )
                      );
                    }}
                    className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-center font-mono text-[10px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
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
                      onChangeCaptionCues(
                        captionCues.map((c, i) =>
                          i === idx ? { ...c, endSec: Number(val.toFixed(2)) } : c
                        )
                      );
                    }}
                    className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-center font-mono text-[10px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                  <span>s</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChangeCaptionCues(captionCues.filter((_, i) => i !== idx))
                  }
                  aria-label={`Remove cue ${idx + 1}`}
                  className="text-slate-400 hover:text-rose-500"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              <textarea
                rows={2}
                aria-label={`Caption cue ${idx + 1} text`}
                value={cue.text}
                onChange={(e) => {
                  const val = e.target.value;
                  onChangeCaptionCues(
                    captionCues.map((c, i) =>
                      i === idx ? { ...c, text: val } : c
                    )
                  );
                }}
                className="w-full resize-none rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
