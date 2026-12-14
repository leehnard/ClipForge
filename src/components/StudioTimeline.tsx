"use client";

import React, { useRef, useState } from "react";
import { ZoomIn, ZoomOut } from "lucide-react";
import { cn, formatTimecode } from "@/lib/format";
import type {
  CaptionCueOverride,
  SerializedClipCandidate,
  SerializedTranscriptSegment,
} from "@/lib/serializers";

interface StudioTimelineProps {
  durationSec: number;
  playheadSec: number;
  activeStartSec: number;
  activeEndSec: number;
  activeCandidateId: string | null;
  candidates: SerializedClipCandidate[];
  captionCues: CaptionCueOverride[];
  transcriptSegments: SerializedTranscriptSegment[];
  onSeek: (sec: number) => void;
  onSelectCandidate: (candidateId: string) => void;
  onRangeChange: (nextStart: number, nextEnd: number) => void;
}

export function StudioTimeline({
  durationSec,
  playheadSec,
  activeStartSec,
  activeEndSec,
  activeCandidateId,
  candidates,
  captionCues,
  transcriptSegments,
  onSeek,
  onSelectCandidate,
  onRangeChange,
}: StudioTimelineProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<1 | 2 | 4>(1);
  const [dragging, setDragging] = useState<"playhead" | "start" | "end" | null>(
    null
  );

  const safeDuration = Math.max(1, durationSec);
  const pct = (sec: number) =>
    `${Math.max(0, Math.min(100, (sec / safeDuration) * 100)).toFixed(3)}%`;

  const clientXToTime = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return playheadSec;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Number((ratio * safeDuration).toFixed(2));
  };

  const handlePointerDown = (
    e: React.PointerEvent,
    mode: "playhead" | "start" | "end"
  ) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDragging(mode);
    const t = clientXToTime(e.clientX);
    if (mode === "playhead") {
      onSeek(t);
    } else if (mode === "start") {
      onRangeChange(Math.min(t, activeEndSec - 3), activeEndSec);
    } else {
      onRangeChange(activeStartSec, Math.max(t, activeStartSec + 3));
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const t = clientXToTime(e.clientX);
    if (dragging === "playhead") {
      onSeek(t);
    } else if (dragging === "start") {
      onRangeChange(Math.min(t, activeEndSec - 3), activeEndSec);
    } else if (dragging === "end") {
      onRangeChange(activeStartSec, Math.max(t, activeStartSec + 3));
    }
  };

  const handlePointerUp = () => {
    setDragging(null);
  };

  const tickCount = zoom === 1 ? 6 : zoom === 2 ? 10 : 16;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) =>
    Number(((safeDuration * i) / tickCount).toFixed(1))
  );

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-[#0F141F]">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Timeline
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {formatTimecode(playheadSec)} / {formatTimecode(safeDuration)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              onRangeChange(Math.min(playheadSec, activeEndSec - 3), activeEndSec)
            }
            className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Set active clip start to playhead"
          >
            Set In [
          </button>
          <button
            type="button"
            onClick={() =>
              onRangeChange(activeStartSec, Math.max(playheadSec, activeStartSec + 3))
            }
            className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Set active clip end to playhead"
          >
            Set Out ]
          </button>
          <div className="ml-1 flex items-center rounded-lg border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setZoom((z) => (z === 4 ? 2 : 1))}
              aria-label="Zoom out timeline"
              className="px-1.5 py-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
              {zoom}x
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => (z === 1 ? 2 : 4))}
              aria-label="Zoom in timeline"
              className="px-1.5 py-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div
          ref={trackRef}
          onPointerDown={(e) => handlePointerDown(e, "playhead")}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          style={{ width: `${zoom * 100}%`, minWidth: "100%" }}
          className="relative select-none rounded-xl border border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-950"
        >
          {/* Time Ruler */}
          <div className="relative mb-2 h-5 border-b border-slate-200 dark:border-slate-800">
            {ticks.map((t, i) => (
              <div
                key={i}
                style={{ left: pct(t) }}
                className="absolute top-0 -translate-x-1/2 font-mono text-[10px] text-slate-400"
              >
                {formatTimecode(t)}
              </div>
            ))}
          </div>

          {/* Track 1: Candidate Clips + Active Trim Region */}
          <div className="space-y-2">
            <div className="relative h-9 rounded-lg bg-slate-200/70 dark:bg-slate-900">
              <span className="pointer-events-none absolute left-2 top-1 z-10 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                Clips
              </span>
              {candidates.map((cand) => {
                const isSelected = cand.id === activeCandidateId;
                const widthPct = Math.max(
                  1.2,
                  ((cand.endSec - cand.startSec) / safeDuration) * 100
                );
                return (
                  <button
                    key={cand.id}
                    type="button"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelectCandidate(cand.id);
                      onSeek(cand.startSec);
                    }}
                    style={{
                      left: pct(cand.startSec),
                      width: `${widthPct.toFixed(3)}%`,
                    }}
                    title={`${cand.title} (${formatTimecode(cand.startSec)} - ${formatTimecode(cand.endSec)})`}
                    className={cn(
                      "absolute top-1.5 h-6 truncate rounded px-1.5 text-left text-[10px] font-semibold transition",
                      isSelected
                        ? "z-10 border border-indigo-300 bg-indigo-600 text-white shadow-sm"
                        : "border border-slate-400/40 bg-slate-600/40 text-slate-100 hover:bg-indigo-500/60"
                    )}
                  >
                    {cand.title}
                  </button>
                );
              })}

              {/* Active Trim Selection Overlay with Draggable Handles */}
              {activeEndSec > activeStartSec && (
                <div
                  style={{
                    left: pct(activeStartSec),
                    width: `${Math.max(1, ((activeEndSec - activeStartSec) / safeDuration) * 100).toFixed(3)}%`,
                  }}
                  className="pointer-events-none absolute inset-y-0 z-20 rounded border-2 border-amber-400 bg-amber-400/10"
                >
                  <button
                    type="button"
                    aria-label="Drag clip start handle"
                    onPointerDown={(e) => handlePointerDown(e, "start")}
                    className="pointer-events-auto absolute -left-1.5 top-0 h-full w-3 cursor-ew-resize rounded-l bg-amber-400"
                  />
                  <button
                    type="button"
                    aria-label="Drag clip end handle"
                    onPointerDown={(e) => handlePointerDown(e, "end")}
                    className="pointer-events-auto absolute -right-1.5 top-0 h-full w-3 cursor-ew-resize rounded-r bg-amber-400"
                  />
                </div>
              )}
            </div>

            {/* Track 2: Caption Cues */}
            <div className="relative h-7 rounded-lg bg-slate-200/70 dark:bg-slate-900">
              <span className="pointer-events-none absolute left-2 top-1 z-10 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                Captions
              </span>
              {captionCues.map((cue) => {
                const widthPct = Math.max(
                  0.8,
                  ((cue.endSec - cue.startSec) / safeDuration) * 100
                );
                return (
                  <button
                    key={cue.id}
                    type="button"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSeek(cue.startSec);
                    }}
                    style={{
                      left: pct(cue.startSec),
                      width: `${widthPct.toFixed(3)}%`,
                    }}
                    title={cue.text}
                    className="absolute top-1 h-5 truncate rounded border border-emerald-400/40 bg-emerald-500/30 px-1 text-left text-[9px] text-emerald-100 hover:bg-emerald-500/50"
                  >
                    {cue.text}
                  </button>
                );
              })}
            </div>

            {/* Track 3: Speech / Audio Activity Track */}
            <div className="relative h-6 rounded-lg bg-slate-200/70 dark:bg-slate-900">
              <span className="pointer-events-none absolute left-2 top-1 z-10 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                Audio
              </span>
              {transcriptSegments.map((seg) => {
                const widthPct = Math.max(
                  0.5,
                  ((seg.endSec - seg.startSec) / safeDuration) * 100
                );
                return (
                  <div
                    key={seg.id}
                    style={{
                      left: pct(seg.startSec),
                      width: `${widthPct.toFixed(3)}%`,
                    }}
                    className="absolute top-1.5 h-3 rounded-sm bg-sky-500/45"
                  />
                );
              })}
            </div>
          </div>

          {/* Synchronized Playhead */}
          <div
            style={{ left: pct(playheadSec) }}
            className="pointer-events-none absolute bottom-1 top-1 z-30 w-0.5 bg-rose-500"
          >
            <div className="-ml-1.5 h-2.5 w-3 rounded-b bg-rose-500" />
          </div>
        </div>
      </div>
    </div>
  );
}
