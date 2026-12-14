"use client";

import React, { useState } from "react";
import {
  Check,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/format";
import type { CreativeSuggestion } from "@/lib/validation/clip";

interface AiSuggestionsPanelProps {
  candidateStatus: string;
  suggestions: CreativeSuggestion[];
  activePreviewSuggestionId: string | null;
  busySuggestionId: string | null;
  isRegenerating: boolean;
  onPreviewSuggestion: (suggestion: CreativeSuggestion | null) => void;
  onApplySuggestion: (suggestion: CreativeSuggestion) => Promise<void> | void;
  onDismissSuggestion: (suggestionId: string) => Promise<void> | void;
  onRegenerateSuggestions: () => Promise<void> | void;
}

const CATEGORY_COLORS: Record<CreativeSuggestion["category"], string> = {
  framing: "border-indigo-500/40 bg-indigo-500/15 text-indigo-200",
  webcam: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  caption: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  pacing: "border-pink-500/40 bg-pink-500/15 text-pink-200",
  effects: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
  audio: "border-violet-500/40 bg-violet-500/15 text-violet-200",
};

export function AiSuggestionsPanel({
  candidateStatus,
  suggestions,
  activePreviewSuggestionId,
  busySuggestionId,
  isRegenerating,
  onPreviewSuggestion,
  onApplySuggestion,
  onDismissSuggestion,
  onRegenerateSuggestions,
}: AiSuggestionsPanelProps) {
  const [showDismissed, setShowDismissed] = useState(false);

  const pending = suggestions.filter((s) => s.status === "pending");
  const applied = suggestions.filter((s) => s.status === "applied");
  const dismissed = suggestions.filter((s) => s.status === "dismissed");

  return (
    <div className="space-y-3" data-testid="ai-suggestions-panel">
      <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-950/25 p-2.5">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
            AI Creative Editor Review
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-400">
            {pending.length} pending · {applied.length} applied
          </p>
        </div>
        <button
          type="button"
          data-testid="rerun-creative-review-btn"
          disabled={isRegenerating}
          onClick={() => void onRegenerateSuggestions()}
          className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
        >
          {isRegenerating ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          Review Clip
        </button>
      </div>

      {candidateStatus === "APPROVED" && (
        <div
          data-testid="approved-edit-guard-notice"
          className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-2.5 py-1.5 text-[11px] text-emerald-200"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          Approved edit is protected — recommendations require your explicit click to apply.
        </div>
      )}

      {pending.length === 0 && applied.length === 0 && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-4 text-center text-xs text-zinc-400">
          Click <strong className="text-zinc-200">Review Clip</strong> to scan subject framing, captions, pacing, and reaction moments.
        </div>
      )}

      <div className="space-y-2">
        {pending.map((item) => {
          const isPreviewing = activePreviewSuggestionId === item.id;
          const isBusy = busySuggestionId === item.id;
          return (
            <div
              key={item.id}
              data-testid={`suggestion-card-${item.id}`}
              className={cn(
                "space-y-2 rounded-lg border p-3 transition-colors",
                isPreviewing
                  ? "border-amber-400/70 bg-amber-950/20"
                  : "border-zinc-800 bg-zinc-950/80"
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
                        CATEGORY_COLORS[item.category]
                      )}
                    >
                      {item.category}
                    </span>
                    <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] font-medium uppercase text-zinc-400">
                      {item.priority}
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      {Math.round(item.confidence * 100)}% conf
                    </span>
                  </div>
                  <h4 className="mt-1 text-xs font-semibold text-white">
                    {item.title}
                  </h4>
                </div>
              </div>

              <div className="space-y-1 text-[11px] leading-relaxed text-zinc-300">
                <p>
                  <span className="font-semibold text-zinc-200">Detected:</span>{" "}
                  {item.detected}
                </p>
                <p>
                  <span className="font-semibold text-zinc-200">Why:</span>{" "}
                  {item.impactReason}
                </p>
                <p>
                  <span className="font-semibold text-indigo-300">Fix:</span>{" "}
                  {item.recommendation}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  type="button"
                  data-testid={`suggestion-preview-${item.id}`}
                  onClick={() => onPreviewSuggestion(isPreviewing ? null : item)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium",
                    isPreviewing
                      ? "border-amber-400 bg-amber-500/20 text-amber-100"
                      : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:text-white"
                  )}
                >
                  {isPreviewing ? (
                    <>
                      <EyeOff className="h-3 w-3" /> Stop Preview
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" /> Preview Before/After
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid={`suggestion-apply-${item.id}`}
                  disabled={isBusy}
                  onClick={() => void onApplySuggestion(item)}
                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3 w-3" />
                  )}
                  Apply
                </button>

                <button
                  type="button"
                  data-testid={`suggestion-dismiss-${item.id}`}
                  disabled={isBusy}
                  onClick={() => void onDismissSuggestion(item.id)}
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
                >
                  <X className="h-3 w-3" /> Dismiss
                </button>
              </div>
            </div>
          );
        })}

        {applied.map((item) => (
          <div
            key={item.id}
            data-testid={`suggestion-applied-${item.id}`}
            className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-2.5 py-2 text-[11px]"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-emerald-200">{item.title}</p>
              <p className="truncate text-[10px] text-emerald-400/80">Applied to clip</p>
            </div>
            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          </div>
        ))}
      </div>

      {dismissed.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowDismissed((v) => !v)}
            className="text-[11px] text-zinc-500 hover:text-zinc-300"
          >
            {showDismissed
              ? `Hide dismissed (${dismissed.length})`
              : `Show dismissed (${dismissed.length})`}
          </button>
          {showDismissed && (
            <div className="mt-1.5 space-y-1">
              {dismissed.map((item) => (
                <div
                  key={item.id}
                  data-testid={`suggestion-dismissed-${item.id}`}
                  className="rounded border border-zinc-800/80 bg-zinc-950/40 px-2.5 py-1.5 text-[11px] text-zinc-500"
                >
                  Dismissed: {item.title}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
