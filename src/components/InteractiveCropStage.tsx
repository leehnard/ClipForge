"use client";

import React, { useRef, useState } from "react";
import {
  CheckSquare,
  Layers,
  Lock,
  Move,
  RotateCcw,
  Shield,
  Sparkles,
  Unlock,
} from "lucide-react";
import type { CaptionTheme, CropMode } from "@prisma/client";
import { cn } from "@/lib/format";
import type { CaptionCueOverride } from "@/lib/serializers";
import {
  ALLOWED_ASPECT_RATIOS,
  REFRAME_MODES,
  type AspectRatio,
  type ReframeMode,
  type RenderSettings,
  type StreamLayoutConfig,
} from "@/lib/validation/clip";
import { StreamSplitPreview } from "./StreamSplitPreview";

const ASPECT_LABELS: Record<AspectRatio, string> = {
  "9:16": "9:16 Vertical",
  "16:9": "16:9 Wide",
  "1:1": "1:1 Square",
  "4:5": "4:5 Feed",
  "3:4": "3:4 Portrait",
  custom: "Custom",
};

const REFRAME_LABELS: Record<ReframeMode, string> = {
  auto_track: "AI Auto-Track Subject",
  center_subject: "Center Subject",
  face_priority: "Face / Webcam Priority",
  character_priority: "Gameplay Character Priority",
  manual: "Manual Framing",
};

export interface BatchTargetOption {
  id: string;
  title: string;
  aspectRatio: string;
}

interface InteractiveCropStageProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  sourceWidth: number;
  sourceHeight: number;
  aspectRatio: AspectRatio;
  cropMode: CropMode;
  customCrop: { x: number; y: number; w: number; h: number } | null;
  streamLayout: StreamLayoutConfig | null;
  playheadSec: number;
  clipStartSec: number;
  isPlaying: boolean;
  activeCue: CaptionCueOverride | null;
  captionTheme: CaptionTheme;
  renderSettings: RenderSettings;
  isReframing?: boolean;
  isBatchApplying?: boolean;
  batchTargets?: BatchTargetOption[];
  onAspectRatioChange: (nextRatio: AspectRatio) => void;
  onUpdateSettings: (patch: Partial<RenderSettings>) => void;
  onAutoReframe: (mode: ReframeMode) => Promise<void> | void;
  onBatchApplyFraming: (candidateIds: string[]) => Promise<void> | void;
}

export function InteractiveCropStage({
  videoRef,
  sourceWidth,
  sourceHeight,
  aspectRatio,
  cropMode,
  customCrop,
  streamLayout,
  playheadSec,
  clipStartSec,
  isPlaying,
  activeCue,
  captionTheme,
  renderSettings,
  isReframing = false,
  isBatchApplying = false,
  batchTargets = [],
  onAspectRatioChange,
  onUpdateSettings,
  onAutoReframe,
  onBatchApplyFraming,
}: InteractiveCropStageProps) {
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showBatchMenu, setShowBatchMenu] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);

  const locked = Boolean(renderSettings.cropLocked);
  const zoom = renderSettings.cropZoom ?? 1;
  const panX = renderSettings.cropPanX ?? 0;
  const panY = renderSettings.cropPanY ?? 0;
  const reframeMode = renderSettings.reframeMode ?? "auto_track";

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startPanX: panX,
      startPanY: panY,
    };
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || locked) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    // Moving content right drags crop window left (intuitive direct manipulation)
    const nextPanX = Number(
      Math.max(-0.5, Math.min(0.5, dragStartRef.current.startPanX - dx / 220)).toFixed(3)
    );
    const nextPanY = Number(
      Math.max(-0.5, Math.min(0.5, dragStartRef.current.startPanY - dy / 320)).toFixed(3)
    );
    onUpdateSettings({
      cropPanX: nextPanX,
      cropPanY: nextPanY,
      reframeMode: "manual",
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragStartRef.current = null;
    }
    setDragging(false);
  };

  const resetFraming = () => {
    onUpdateSettings({
      cropZoom: 1,
      cropPanX: 0,
      cropPanY: 0,
    });
  };

  const toggleBatchId = (id: string) => {
    setSelectedBatchIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-2.5">
      {/* Aspect Ratio Selector Strip */}
      <div className="flex flex-wrap items-center gap-1" data-testid="aspect-ratio-strip">
        {ALLOWED_ASPECT_RATIOS.map((ratio) => (
          <button
            key={ratio}
            type="button"
            data-testid={`aspect-ratio-btn-${ratio}`}
            onClick={() => onAspectRatioChange(ratio)}
            className={cn(
              "rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors",
              aspectRatio === ratio
                ? "border-indigo-400 bg-indigo-500/20 text-indigo-100"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            )}
          >
            {ASPECT_LABELS[ratio]}
          </button>
        ))}
      </div>

      {aspectRatio === "custom" && (
        <div
          data-testid="custom-aspect-inputs"
          className="grid grid-cols-2 gap-2 rounded-lg border border-zinc-800 bg-zinc-950/80 p-2"
        >
          <label className="text-[10px] text-zinc-400">
            Width (even px)
            <input
              type="number"
              min={360}
              max={1920}
              step={2}
              value={renderSettings.customAspectWidth ?? 1080}
              onChange={(e) => {
                const raw = Number(e.target.value);
                const even = Math.max(360, Math.min(1920, Math.round(raw / 2) * 2));
                onUpdateSettings({ customAspectWidth: even });
              }}
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            />
          </label>
          <label className="text-[10px] text-zinc-400">
            Height (even px)
            <input
              type="number"
              min={360}
              max={1920}
              step={2}
              value={renderSettings.customAspectHeight ?? 1920}
              onChange={(e) => {
                const raw = Number(e.target.value);
                const even = Math.max(360, Math.min(1920, Math.round(raw / 2) * 2));
                onUpdateSettings({ customAspectHeight: even });
              }}
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            />
          </label>
        </div>
      )}

      {/* Draggable Live Preview Stage */}
      <div
        data-testid="interactive-crop-stage"
        data-crop-locked={locked ? "true" : "false"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        title={
          locked
            ? "Crop locked — unlock to drag/pan frame"
            : "Drag to pan crop window · Adjust zoom below"
        }
        className={cn(
          "relative select-none rounded-xl transition-shadow",
          !locked ? "cursor-grab active:cursor-grabbing" : "cursor-default",
          dragging ? "ring-2 ring-indigo-400" : ""
        )}
      >
        <StreamSplitPreview
          videoRef={videoRef}
          sourceWidth={sourceWidth}
          sourceHeight={sourceHeight}
          aspectRatio={aspectRatio}
          cropMode={cropMode}
          customCrop={customCrop}
          streamLayout={streamLayout}
          playheadSec={playheadSec}
          clipStartSec={clipStartSec}
          isPlaying={isPlaying}
          activeCue={activeCue}
          captionTheme={captionTheme}
          renderSettings={renderSettings}
        />

        {/* Subtle interaction pill bottom-right of container */}
        <div className="pointer-events-none mt-1.5 flex items-center justify-between text-[10px] text-zinc-400">
          <span className="inline-flex items-center gap-1">
            <Move className="h-3 w-3 text-indigo-400" />
            {locked ? "Locked" : "Drag stage to pan"}
          </span>
          <span className="font-mono text-zinc-300" data-testid="crop-transform-readout">
            {zoom.toFixed(2)}x · X {Math.round(panX * 100)}% · Y {Math.round(panY * 100)}%
          </span>
        </div>
      </div>

      {/* Framing Toolbar: Zoom + Lock + Safe Zone + Reset */}
      <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <label className="flex flex-1 items-center gap-2 text-[11px] text-zinc-300">
            <span className="shrink-0 font-medium">Zoom</span>
            <input
              type="range"
              data-testid="crop-zoom-slider"
              min={1}
              max={2.4}
              step={0.05}
              disabled={locked}
              value={zoom}
              onChange={(e) =>
                onUpdateSettings({ cropZoom: Number(e.target.value) })
              }
              className="w-full accent-indigo-500"
            />
            <span className="w-9 text-right font-mono text-[10px] text-zinc-400">
              {zoom.toFixed(2)}x
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="crop-lock-toggle"
            onClick={() => onUpdateSettings({ cropLocked: !locked })}
            className={cn(
              "inline-flex items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium",
              locked
                ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:text-white"
            )}
          >
            {locked ? (
              <>
                <Lock className="h-3 w-3" /> Crop Locked
              </>
            ) : (
              <>
                <Unlock className="h-3 w-3" /> Lock Crop
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="safe-area-toggle"
            onClick={() =>
              onUpdateSettings({
                captionShowSafeAreaGuides: !renderSettings.captionShowSafeAreaGuides,
              })
            }
            className={cn(
              "inline-flex items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium",
              renderSettings.captionShowSafeAreaGuides
                ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:text-white"
            )}
          >
            <Shield className="h-3 w-3" /> Safe Zone
          </button>

          <button
            type="button"
            data-testid="reset-framing-btn"
            onClick={resetFraming}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-300 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
        </div>

        {/* AI Auto-Reframe */}
        <div className="flex items-center gap-1.5 border-t border-zinc-800/80 pt-2">
          <select
            data-testid="reframe-mode-select"
            value={reframeMode}
            onChange={(e) =>
              onUpdateSettings({ reframeMode: e.target.value as ReframeMode })
            }
            className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200"
          >
            {REFRAME_MODES.map((m) => (
              <option key={m} value={m}>
                {REFRAME_LABELS[m]}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="auto-reframe-btn"
            disabled={isReframing}
            onClick={() => void onAutoReframe(reframeMode)}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            {isReframing ? "Reframing…" : "Auto-Reframe"}
          </button>
        </div>

        {/* Multi-Clip Batch Framing Apply */}
        {batchTargets.length > 0 && (
          <div className="border-t border-zinc-800/80 pt-2">
            <button
              type="button"
              data-testid="batch-framing-toggle"
              onClick={() => {
                if (selectedBatchIds.length === 0) {
                  setSelectedBatchIds(batchTargets.map((b) => b.id));
                }
                setShowBatchMenu((v) => !v);
              }}
              className="inline-flex w-full items-center justify-between rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 hover:text-white"
            >
              <span className="inline-flex items-center gap-1.5">
                <Layers className="h-3 w-3 text-indigo-400" />
                Batch Apply Ratio / Crop ({batchTargets.length} other clips)
              </span>
              <span className="text-[10px] text-zinc-500">
                {showBatchMenu ? "Hide" : "Select"}
              </span>
            </button>

            {showBatchMenu && (
              <div className="mt-2 space-y-2 rounded border border-zinc-800 bg-zinc-900/90 p-2">
                <div className="max-h-28 space-y-1 overflow-y-auto">
                  {batchTargets.map((target) => {
                    const checked = selectedBatchIds.includes(target.id);
                    return (
                      <label
                        key={target.id}
                        className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-zinc-300"
                      >
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleBatchId(target.id)}
                            className="accent-indigo-500"
                          />
                          <span className="truncate">{target.title}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                          {target.aspectRatio}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <button
                  type="button"
                  data-testid="batch-framing-btn"
                  disabled={isBatchApplying || selectedBatchIds.length === 0}
                  onClick={() => void onBatchApplyFraming(selectedBatchIds)}
                  className="inline-flex w-full items-center justify-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <CheckSquare className="h-3 w-3" />
                  {isBatchApplying
                    ? "Applying…"
                    : `Apply ${ASPECT_LABELS[aspectRatio]} Framing to ${selectedBatchIds.length} Clip(s)`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
