"use client";

import React from "react";
import {
  AlertTriangle,
  Eye,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Subtitles,
  Trash2,
} from "lucide-react";
import type { CaptionTheme } from "@prisma/client";
import {
  applyCaptionPreset,
  CAPTION_PRESETS,
  resolveShowCaptionBackground,
} from "@/lib/captions/caption-presets";
import { cn } from "@/lib/format";
import type { CaptionCueOverride } from "@/lib/serializers";
import {
  CAPTION_ANIMATION_STYLES,
  CAPTION_FONT_FAMILIES,
  type CaptionAnimationStyle,
  type CaptionFontFamily,
  type CaptionPresetId,
  type RenderSettings,
} from "@/lib/validation/clip";

interface CaptionStudioPanelProps {
  totalDuration: number;
  startSec: number;
  endSec: number;
  captionTheme: CaptionTheme;
  renderSettings: RenderSettings;
  captionCues: CaptionCueOverride[];
  isPlaceholderTranscript?: boolean;
  onChangeCaptionTheme: (theme: CaptionTheme) => void;
  onChangeRenderSettings: (next: RenderSettings) => void;
  onChangeCaptionCues: (cues: CaptionCueOverride[]) => void;
  onResetCuesFromTranscript: () => void;
  onBatchApplyCaptionBackground?: (showBackground: boolean) => Promise<void> | void;
  batchCount?: number;
  onSaveCaptionSettings?: () => Promise<void> | void;
  saving?: boolean;
}

const ANIM_LABELS: Record<CaptionAnimationStyle, string> = {
  none: "None",
  pop: "Pop In",
  fade: "Soft Fade",
  slide_up: "Slide Up",
  karaoke: "Karaoke Sweep",
};

export function CaptionStudioPanel({
  totalDuration,
  startSec,
  endSec,
  captionTheme,
  renderSettings,
  captionCues,
  isPlaceholderTranscript = false,
  onChangeCaptionTheme,
  onChangeRenderSettings,
  onChangeCaptionCues,
  onResetCuesFromTranscript,
  onBatchApplyCaptionBackground,
  batchCount = 0,
  onSaveCaptionSettings,
  saving = false,
}: CaptionStudioPanelProps) {
  const showBg = resolveShowCaptionBackground(
    captionTheme,
    renderSettings.showCaptionBackground
  );

  const handleToggleBackground = () => {
    const nextVal = !showBg;
    onChangeRenderSettings({
      ...renderSettings,
      showCaptionBackground: nextVal,
      captionPreset: nextVal
        ? renderSettings.captionPreset === "no_background"
          ? "clean_minimal"
          : renderSettings.captionPreset
        : "no_background",
      captionBackgroundOpacity: nextVal
        ? Math.max(0.4, renderSettings.captionBackgroundOpacity ?? 0.72)
        : 0,
      captionOutlineWidth: nextVal
        ? renderSettings.captionOutlineWidth
        : Math.max(6, renderSettings.captionOutlineWidth ?? 6),
      captionShadowDepth: nextVal
        ? renderSettings.captionShadowDepth
        : Math.max(3, renderSettings.captionShadowDepth ?? 3),
    });
  };

  const handleSelectPreset = (presetId: CaptionPresetId) => {
    const applied = applyCaptionPreset(presetId, renderSettings);
    onChangeCaptionTheme(applied.captionTheme);
    onChangeRenderSettings(applied.renderSettings);
  };

  return (
    <div className="space-y-3.5 text-xs" data-testid="caption-studio-panel">
      {onSaveCaptionSettings && (
        <div className="flex items-center justify-end">
          <button
            type="button"
            data-testid="caption-studio-save-btn"
            disabled={saving}
            onClick={() => void onSaveCaptionSettings()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "Saving…" : "Save Caption Style"}
          </button>
        </div>
      )}
      {/* Primary Background Box Toggle */}
      <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/20 p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <Subtitles className="h-3.5 w-3.5 text-indigo-400" />
              Show Caption Background
            </p>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              {showBg
                ? "Background box ON behind caption text"
                : "Transparent text only — crisp outline + shadow, no box"}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showBg}
            data-testid="caption-background-toggle"
            onClick={handleToggleBackground}
            className={cn(
              "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
              showBg
                ? "border-indigo-400 bg-indigo-600"
                : "border-zinc-700 bg-zinc-800"
            )}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 transform rounded-full bg-white transition-transform",
                showBg ? "translate-x-5" : "translate-x-1"
              )}
            />
          </button>
        </div>

        {showBg ? (
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-indigo-500/20 pt-2.5 text-[11px]">
            <label>
              <span className="mb-1 block text-zinc-400">Box Color</span>
              <input
                type="color"
                data-testid="caption-bg-color"
                value={renderSettings.captionBackgroundColor ?? "#0F172A"}
                onChange={(e) =>
                  onChangeRenderSettings({
                    ...renderSettings,
                    captionBackgroundColor: e.target.value,
                  })
                }
                className="h-7 w-full cursor-pointer rounded border border-zinc-700 bg-transparent p-0.5"
              />
            </label>
            <label>
              <span className="mb-1 flex justify-between text-zinc-400">
                <span>Opacity</span>
                <span className="font-mono">
                  {Math.round((renderSettings.captionBackgroundOpacity ?? 0.72) * 100)}%
                </span>
              </span>
              <input
                type="range"
                data-testid="caption-bg-opacity"
                min={0.1}
                max={1}
                step={0.05}
                value={renderSettings.captionBackgroundOpacity ?? 0.72}
                onChange={(e) =>
                  onChangeRenderSettings({
                    ...renderSettings,
                    captionBackgroundOpacity: Number(e.target.value),
                  })
                }
                className="mt-1.5 w-full accent-indigo-500"
              />
            </label>
            <label>
              <span className="mb-1 flex justify-between text-zinc-400">
                <span>Corner Radius</span>
                <span className="font-mono">
                  {renderSettings.captionBackgroundRadius ?? 10}px
                </span>
              </span>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={renderSettings.captionBackgroundRadius ?? 10}
                onChange={(e) =>
                  onChangeRenderSettings({
                    ...renderSettings,
                    captionBackgroundRadius: Number(e.target.value),
                  })
                }
                className="w-full accent-indigo-500"
              />
            </label>
            <label>
              <span className="mb-1 flex justify-between text-zinc-400">
                <span>Box Padding</span>
                <span className="font-mono">
                  {renderSettings.captionBackgroundPadding ?? 10}px
                </span>
              </span>
              <input
                type="range"
                min={2}
                max={24}
                step={1}
                value={renderSettings.captionBackgroundPadding ?? 10}
                onChange={(e) =>
                  onChangeRenderSettings({
                    ...renderSettings,
                    captionBackgroundPadding: Number(e.target.value),
                  })
                }
                className="w-full accent-indigo-500"
              />
            </label>
          </div>
        ) : (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded border border-emerald-500/30 bg-emerald-950/20 px-2.5 py-1.5 text-[11px] text-emerald-200">
            <span>Text-only clarity mode active — zero background plate in preview & render.</span>
          </div>
        )}

        {onBatchApplyCaptionBackground && batchCount > 0 && (
          <button
            type="button"
            data-testid="batch-apply-caption-bg-btn"
            onClick={() => void onBatchApplyCaptionBackground(showBg)}
            className="mt-2.5 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:text-white"
          >
            Apply Background Setting ({showBg ? "ON" : "OFF"}) to {batchCount} Other Clip(s)
          </button>
        )}
      </div>

      {/* 7 Caption Style Presets */}
      <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
        <span className="flex items-center gap-1.5 font-semibold text-white">
          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
          Caption Style Presets (7)
        </span>
        <div className="grid grid-cols-2 gap-1.5" data-testid="caption-presets-grid">
          {CAPTION_PRESETS.map((preset) => {
            const active = renderSettings.captionPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`caption-preset-${preset.id}`}
                onClick={() => handleSelectPreset(preset.id)}
                className={cn(
                  "rounded-lg border p-2 text-left transition-colors",
                  active
                    ? "border-indigo-400 bg-indigo-500/20 text-white"
                    : "border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:border-zinc-700"
                )}
              >
                <div className="text-[11px] font-semibold">{preset.label}</div>
                <div className="mt-0.5 line-clamp-1 text-[10px] text-zinc-400">
                  {preset.description}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Typography, Colors, Outline, Shadow & Animation */}
      <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: "CLEAN", label: "Clean Mode" },
              { id: "BOLD", label: "Bold Mode" },
              { id: "WORD_BY_WORD", label: "Word-by-Word" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeCaptionTheme(opt.id)}
              className={cn(
                "rounded border py-1 text-[10px] font-semibold",
                captionTheme === opt.id
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300"
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <label>
            <span className="mb-1 block text-zinc-400">Font Family</span>
            <select
              data-testid="caption-font-family"
              value={renderSettings.captionFontFamily ?? "DejaVu Sans"}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionFontFamily: e.target.value as CaptionFontFamily,
                })
              }
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            >
              {CAPTION_FONT_FAMILIES.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-zinc-400">Weight</span>
            <select
              value={renderSettings.captionFontWeight ?? "bold"}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionFontWeight: e.target.value as "normal" | "bold" | "black",
                })
              }
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            >
              <option value="normal">Normal</option>
              <option value="bold">Bold</option>
              <option value="black">Black / Heavy</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px]">
          <label>
            <span className="mb-1 block text-zinc-400">Text</span>
            <input
              type="color"
              value={renderSettings.captionPrimaryColor}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionPrimaryColor: e.target.value,
                })
              }
              className="h-7 w-full cursor-pointer rounded border border-zinc-700 bg-transparent p-0.5"
            />
          </label>
          <label>
            <span className="mb-1 block text-zinc-400">Highlight</span>
            <input
              type="color"
              value={renderSettings.captionHighlightColor}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionHighlightColor: e.target.value,
                })
              }
              className="h-7 w-full cursor-pointer rounded border border-zinc-700 bg-transparent p-0.5"
            />
          </label>
          <label>
            <span className="mb-1 block text-zinc-400">Outline</span>
            <input
              type="color"
              value={renderSettings.captionOutlineColor ?? "#000000"}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionOutlineColor: e.target.value,
                })
              }
              className="h-7 w-full cursor-pointer rounded border border-zinc-700 bg-transparent p-0.5"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <label>
            <span className="mb-1 flex justify-between text-zinc-400">
              <span>Size</span>
              <span className="font-mono">
                {Math.round((renderSettings.captionFontScale ?? 1) * 100)}%
              </span>
            </span>
            <input
              type="range"
              min={0.75}
              max={1.4}
              step={0.05}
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
            <span className="mb-1 flex justify-between text-zinc-400">
              <span>Outline Width</span>
              <span className="font-mono">
                {renderSettings.captionOutlineWidth ?? 6}px
              </span>
            </span>
            <input
              type="range"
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
          <label>
            <span className="mb-1 flex justify-between text-zinc-400">
              <span>Drop Shadow</span>
              <span className="font-mono">
                {renderSettings.captionShadowDepth ?? 2}px
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={8}
              step={1}
              value={renderSettings.captionShadowDepth ?? 2}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionShadowDepth: Number(e.target.value),
                })
              }
              className="w-full accent-indigo-500"
            />
          </label>
          <label>
            <span className="mb-1 flex justify-between text-zinc-400">
              <span>Line Spacing</span>
              <span className="font-mono">
                {(renderSettings.captionLineSpacing ?? 1.15).toFixed(2)}
              </span>
            </span>
            <input
              type="range"
              min={0.9}
              max={1.7}
              step={0.05}
              value={renderSettings.captionLineSpacing ?? 1.15}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionLineSpacing: Number(e.target.value),
                })
              }
              className="w-full accent-indigo-500"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <label>
            <span className="mb-1 block text-zinc-400">Position</span>
            <select
              value={renderSettings.captionPosition}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionPosition: e.target.value as "bottom" | "center" | "top",
                })
              }
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            >
              <option value="bottom">Bottom Safe Zone</option>
              <option value="center">Center Frame</option>
              <option value="top">Top (Below Webcam)</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-zinc-400">Animation</span>
            <select
              data-testid="caption-animation-select"
              value={renderSettings.captionAnimation ?? "none"}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionAnimation: e.target.value as CaptionAnimationStyle,
                })
              }
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
            >
              {CAPTION_ANIMATION_STYLES.map((anim) => (
                <option key={anim} value={anim}>
                  {ANIM_LABELS[anim]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[11px] text-zinc-300">
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800 px-2 py-1">
            <input
              type="checkbox"
              checked={Boolean(renderSettings.captionBurstMode)}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionBurstMode: e.target.checked,
                })
              }
              className="accent-indigo-500"
            />
            Word bursts (2–4 words)
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800 px-2 py-1">
            <input
              type="checkbox"
              checked={Boolean(renderSettings.captionShowSafeAreaGuides)}
              onChange={(e) =>
                onChangeRenderSettings({
                  ...renderSettings,
                  captionShowSafeAreaGuides: e.target.checked,
                })
              }
              className="accent-indigo-500"
            />
            <Eye className="h-3 w-3 text-amber-300" /> Safe area overlay
          </label>
        </div>

        <label className="block text-[11px]">
          <span className="mb-1 block text-zinc-400">
            Highlighted Keywords (comma-separated)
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
            placeholder="clutch, insane, final"
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-white"
          />
        </label>
      </div>

      {/* Editable Timed Cues */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
        {isPlaceholderTranscript && (
          <div className="mb-2 flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[10px] text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Placeholder timing markers active. Import .srt/.vtt in Transcript tab for verbatim subtitles.
            </span>
          </div>
        )}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-semibold text-white">
            Timed Caption Cues ({captionCues.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onResetCuesFromTranscript}
              className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-0.5 text-[10px] text-zinc-300 hover:text-white"
            >
              <RotateCcw className="h-3 w-3" /> Sync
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
              className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white"
            >
              <Plus className="h-3 w-3" /> Add
            </button>
          </div>
        </div>

        <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
          {captionCues.map((cue, idx) => (
            <div
              key={cue.id}
              className="space-y-1 rounded border border-zinc-800 bg-zinc-900/70 p-2"
            >
              <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-indigo-400">
                <div className="flex items-center gap-1">
                  <input
                    type="number"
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
                    className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-center text-white"
                  />
                  <span>→</span>
                  <input
                    type="number"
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
                    className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-center text-white"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChangeCaptionCues(captionCues.filter((_, i) => i !== idx))
                  }
                  className="text-zinc-500 hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              <textarea
                rows={2}
                value={cue.text}
                onChange={(e) => {
                  const val = e.target.value;
                  onChangeCaptionCues(
                    captionCues.map((c, i) =>
                      i === idx ? { ...c, text: val } : c
                    )
                  );
                }}
                className="w-full resize-none rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-white"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
