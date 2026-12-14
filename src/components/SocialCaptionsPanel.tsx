"use client";

import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Hash,
  Loader2,
  RefreshCw,
  Share2,
  Smile,
} from "lucide-react";
import { cn } from "@/lib/format";
import {
  SOCIAL_CAPTION_STYLES,
  SOCIAL_PLATFORMS,
  type SocialCaptionItem,
  type SocialCaptionStyle,
  type SocialCaptionsBundle,
  type SocialPlatform,
} from "@/lib/validation/clip";

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
  youtube_shorts: "YouTube Shorts",
  facebook_reels: "Facebook Reels",
};

const STYLE_LABELS: Record<SocialCaptionStyle, string> = {
  gen_z: "Gen Z",
  funny_meme: "Funny / Meme",
  viral_hook: "Viral Hook",
  gaming_creator: "Gaming / Creator",
  storytelling: "Storytelling",
  minimal: "Minimal",
  hype: "Hype",
  engagement: "Engagement",
  professional: "Professional",
};

interface SocialCaptionsPanelProps {
  bundle: SocialCaptionsBundle | null;
  isGenerating: boolean;
  onGenerate: (params: {
    platform: SocialPlatform;
    styles: SocialCaptionStyle[];
    includeEmojis: boolean;
    count: number;
  }) => Promise<void> | void;
  onSaveEditedCaption: (itemId: string, editedCaption: string) => Promise<void> | void;
}

export function SocialCaptionsPanel({
  bundle,
  isGenerating,
  onGenerate,
  onSaveEditedCaption,
}: SocialCaptionsPanelProps) {
  const [platform, setPlatform] = useState<SocialPlatform>(
    bundle?.platform ?? "tiktok"
  );
  const [selectedStyles, setSelectedStyles] = useState<SocialCaptionStyle[]>(
    bundle?.styles && bundle.styles.length > 0
      ? bundle.styles
      : [...SOCIAL_CAPTION_STYLES]
  );
  const [includeEmojis, setIncludeEmojis] = useState<boolean>(
    bundle?.includeEmojis ?? true
  );
  const [variant, setVariant] = useState<"short" | "long">("short");
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  useEffect(() => {
    if (!bundle) return;
    setPlatform(bundle.platform);
    setIncludeEmojis(bundle.includeEmojis);
  }, [bundle]);

  const toggleStyle = (style: SocialCaptionStyle) => {
    setSelectedStyles((prev) => {
      if (prev.includes(style)) {
        return prev.length === 1 ? prev : prev.filter((s) => s !== style);
      }
      return [...prev, style];
    });
  };

  const getDisplayCaption = (item: SocialCaptionItem): string => {
    if (draftEdits[item.id] !== undefined) return draftEdits[item.id];
    if (item.editedCaption) return item.editedCaption;
    return variant === "long" ? item.longCaption : item.shortCaption;
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for headless environments without clipboard write permission
    }
    setCopiedId(key);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const handleSaveEdit = async (itemId: string) => {
    const val = draftEdits[itemId];
    if (!val || !val.trim()) return;
    setSavingId(itemId);
    try {
      await onSaveEditedCaption(itemId, val.trim());
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-3" data-testid="social-captions-panel">
      <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Share2 className="h-3.5 w-3.5 text-indigo-400" />
            Social Media Upload Captions
          </p>
          <button
            type="button"
            data-testid="social-emoji-toggle"
            data-emojis-enabled={includeEmojis ? "true" : "false"}
            onClick={() => setIncludeEmojis((v) => !v)}
            className={cn(
              "inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium",
              includeEmojis
                ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                : "border-zinc-700 bg-zinc-900 text-zinc-400"
            )}
          >
            <Smile className="h-3 w-3" />
            Emojis: {includeEmojis ? "ON" : "OFF"}
          </button>
        </div>

        {/* Platform Selector */}
        <div className="grid grid-cols-2 gap-1" data-testid="social-platform-selector">
          {SOCIAL_PLATFORMS.map((p) => (
            <button
              key={p}
              type="button"
              data-testid={`social-platform-${p}`}
              onClick={() => setPlatform(p)}
              className={cn(
                "rounded border px-2 py-1 text-[11px] font-medium transition-colors",
                platform === p
                  ? "border-indigo-400 bg-indigo-500/20 text-indigo-100"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              )}
            >
              {PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>

        {/* All 9 Style Toggles */}
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Styles ({selectedStyles.length}/9)
          </p>
          <div className="flex flex-wrap gap-1" data-testid="social-style-selector">
            {SOCIAL_CAPTION_STYLES.map((style) => {
              const active = selectedStyles.includes(style);
              return (
                <button
                  key={style}
                  type="button"
                  data-testid={`social-style-${style}`}
                  onClick={() => toggleStyle(style)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
                    active
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                      : "border-zinc-800 bg-zinc-900 text-zinc-500 hover:text-zinc-300"
                  )}
                >
                  {STYLE_LABELS[style]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="inline-flex rounded border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
            <button
              type="button"
              data-testid="social-variant-short"
              onClick={() => setVariant("short")}
              className={cn(
                "rounded px-2 py-0.5 font-medium",
                variant === "short" ? "bg-indigo-600 text-white" : "text-zinc-400"
              )}
            >
              Short
            </button>
            <button
              type="button"
              data-testid="social-variant-long"
              onClick={() => setVariant("long")}
              className={cn(
                "rounded px-2 py-0.5 font-medium",
                variant === "long" ? "bg-indigo-600 text-white" : "text-zinc-400"
              )}
            >
              Long
            </button>
          </div>

          <button
            type="button"
            data-testid="generate-social-captions-btn"
            disabled={isGenerating}
            onClick={() =>
              void onGenerate({
                platform,
                styles: selectedStyles,
                includeEmojis,
                count: Math.max(7, Math.min(9, selectedStyles.length)),
              })
            }
            className="inline-flex items-center gap-1 rounded bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {isGenerating ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            {bundle ? "Regenerate Captions" : "Generate Captions"}
          </button>
        </div>
      </div>

      {/* Generated Caption Cards */}
      {!bundle || bundle.items.length === 0 ? (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-center text-xs text-zinc-400">
          Pick your platform & vibe styles above, then click <strong className="text-zinc-200">Generate Captions</strong>.
        </div>
      ) : (
        <div className="space-y-2.5" data-testid="social-caption-cards">
          {bundle.items.map((item) => {
            const textVal = getDisplayCaption(item);
            const hashtagString = item.hashtags.join(" ");
            const isDirty =
              draftEdits[item.id] !== undefined &&
              draftEdits[item.id] !==
                (item.editedCaption ??
                  (variant === "long" ? item.longCaption : item.shortCaption));

            return (
              <div
                key={item.id}
                data-testid={`social-card-${item.id}`}
                className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/80 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                    {STYLE_LABELS[item.style]}
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    {PLATFORM_LABELS[item.platform]}
                  </span>
                </div>

                <textarea
                  rows={variant === "long" ? 4 : 2}
                  data-testid={`social-textarea-${item.id}`}
                  value={textVal}
                  onChange={(e) =>
                    setDraftEdits((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  onBlur={() => {
                    if (isDirty) void handleSaveEdit(item.id);
                  }}
                  className="w-full rounded border border-zinc-800 bg-zinc-900/90 px-2 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />

                <div className="flex flex-wrap gap-1">
                  {item.hashtags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-0.5 rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-sky-300"
                    >
                      <Hash className="h-2.5 w-2.5" />
                      {tag.replace(/^#/, "")}
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`copy-caption-${item.id}`}
                      onClick={() => void copyText(`${item.id}-plain`, textVal)}
                      className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
                    >
                      {copiedId === `${item.id}-plain` ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy Caption
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid={`copy-caption-hashtags-${item.id}`}
                      onClick={() =>
                        void copyText(
                          `${item.id}-hash`,
                          `${textVal}\n\n${hashtagString}`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[10px] font-medium text-indigo-100 hover:bg-indigo-500/25"
                    >
                      {copiedId === `${item.id}-hash` ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" /> Copied All
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy + Hashtags
                        </>
                      )}
                    </button>
                  </div>

                  {isDirty && (
                    <button
                      type="button"
                      data-testid={`save-social-edit-${item.id}`}
                      disabled={savingId === item.id}
                      onClick={() => void handleSaveEdit(item.id)}
                      className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                    >
                      {savingId === item.id ? "Saving…" : "Save"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
