import type { CaptionCueOverride } from "@/lib/serializers";
import {
  SOCIAL_CAPTION_STYLES,
  type SocialCaptionItem,
  type SocialCaptionStyle,
  type SocialCaptionsBundle,
  type SocialPlatform,
} from "@/lib/validation/clip";

const EMOJI_STRIP_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

function cleanTextForEmojiToggle(text: string, includeEmojis: boolean): string {
  if (includeEmojis) return text;
  return text.replace(EMOJI_STRIP_REGEX, "").replace(/\s{2,}/g, " ").trim();
}

function extractClipAnchors(params: {
  title: string;
  transcriptExcerpt: string;
  captionCues: CaptionCueOverride[];
  tags: string[];
}): {
  hookQuote: string;
  keyTopic: string;
  keywords: string[];
  hashtags: string[];
} {
  const cuesText = params.captionCues.map((c) => c.text.trim()).filter(Boolean);
  const firstLine = (
    cuesText[0] ||
    params.transcriptExcerpt.split(/[.!?]/)[0] ||
    params.title
  )
    .replace(/\s+/g, " ")
    .trim();

  const hookQuote =
    firstLine.length > 72 ? `${firstLine.slice(0, 69).trim()}…` : firstLine;

  const stop = new Set([
    "about",
    "after",
    "because",
    "before",
    "being",
    "could",
    "going",
    "great",
    "really",
    "right",
    "should",
    "still",
    "their",
    "there",
    "these",
    "think",
    "those",
    "would",
    "watch",
    "video",
  ]);
  const words = `${params.title} ${params.transcriptExcerpt} ${cuesText.join(" ")}`
    .split(/\s+/)
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter((w) => w.length >= 4 && !stop.has(w));

  const uniqueKeywords = Array.from(new Set([...params.tags, ...words])).slice(0, 6);
  const keyTopic = params.title.trim() || uniqueKeywords[0] || "this moment";

  const topicHashtags = uniqueKeywords
    .map((k) => `#${k.replace(/[^a-zA-Z0-9]/g, "")}`)
    .filter((h) => h.length > 2)
    .slice(0, 4);

  return {
    hookQuote,
    keyTopic,
    keywords: uniqueKeywords,
    hashtags: topicHashtags,
  };
}

function buildPlatformHashtags(
  platform: SocialPlatform,
  topicTags: string[],
  isStreaming: boolean
): string[] {
  const base: Record<SocialPlatform, string[]> = {
    tiktok: isStreaming
      ? ["#fyp", "#gamingclips", "#twitchclips", "#streamer"]
      : ["#fyp", "#viral", "#shorts", "#creator"],
    instagram_reels: isStreaming
      ? ["#reels", "#gamingreels", "#streamerlife", "#clips"]
      : ["#reels", "#instagramreels", "#trending", "#explore"],
    youtube_shorts: isStreaming
      ? ["#shorts", "#gaming", "#ytshorts", "#clutch"]
      : ["#shorts", "#youtubeshorts", "#highlights", "#viral"],
    facebook_reels: isStreaming
      ? ["#fbreels", "#gaming", "#livestream", "#highlights"]
      : ["#reels", "#facebookreels", "#watchnow", "#creator"],
  };
  return Array.from(new Set([...topicTags, ...base[platform]])).slice(0, 6);
}

const PLATFORM_CTA: Record<SocialPlatform, string> = {
  tiktok: "Comment your timestamp reaction below 👇",
  instagram_reels: "Save this clip & send it to your duo 🔁",
  youtube_shorts: "Subscribe for daily highlight drops 🔔",
  facebook_reels: "Follow & share with your squad 👇",
};

function composeOptionByStyle(params: {
  style: SocialCaptionStyle;
  variantIndex: number;
  platform: SocialPlatform;
  includeEmojis: boolean;
  hookQuote: string;
  keyTopic: string;
  durationSec: number;
  isStreaming: boolean;
  hashtags: string[];
}): SocialCaptionItem {
  const {
    style,
    variantIndex,
    platform,
    includeEmojis,
    hookQuote,
    keyTopic,
    durationSec,
    isStreaming,
    hashtags,
  } = params;
  const durLabel = `${Math.round(durationSec)}s`;
  const cta = cleanTextForEmojiToggle(PLATFORM_CTA[platform], includeEmojis);

  let hookLine = "";
  let shortCaption = "";
  let longCaption = "";

  switch (style) {
    case "gen_z":
      hookLine = "nah the timing on this is unreal 😭";
      shortCaption = `bro said "${hookQuote}" and everything went sideways 💀`;
      longCaption = `${shortCaption}\n\n${keyTopic} had the whole chat spinning in under ${durLabel}. ${cta}`;
      break;
    case "funny_meme":
      hookLine = "POV: you blinked for half a second 😂";
      shortCaption = `Nobody:\nLiterally ${keyTopic}: "${hookQuote}" 😅`;
      longCaption = `${shortCaption}\n\nTell me why this turned into an instant core memory in ${durLabel}. ${cta}`;
      break;
    case "viral_hook":
      hookLine = `Wait until the end of this ${durLabel} moment 👀`;
      shortCaption = `Wait for the switch-up: "${hookQuote}" 🔥`;
      longCaption = `Watch the pacing from second 1 — "${hookQuote}" changes the entire momentum of ${keyTopic}. Would you have reacted faster?`;
      break;
    case "gaming_creator":
      hookLine = isStreaming
        ? "Live reaction + clutch cam breakdown 🎮"
        : "Creator breakdown you almost missed 🎯";
      shortCaption = `${keyTopic} — when "${hookQuote}" decides the whole round ⚡`;
      longCaption = `${shortCaption}\n\nFull split-frame highlight locked at ${durLabel}. Drop a rating from 1–10 below.`;
      break;
    case "storytelling":
      hookLine = `How ${keyTopic} escalated in ${durLabel} ✨`;
      shortCaption = `It started calmly until "${hookQuote}" changed the whole scene.`;
      longCaption = `Here is the exact build-up behind "${keyTopic}":\n1) Watch the first beat\n2) Catch the line "${hookQuote}"\n3) See the immediate reaction.\n\n${cta}`;
      break;
    case "minimal":
      hookLine = keyTopic;
      shortCaption = `${keyTopic} — "${hookQuote}"`;
      longCaption = `${keyTopic}.\n"${hookQuote}"\nClean ${durLabel} cut.`;
      break;
    case "hype":
      hookLine = "NO WAY THAT ACTUALLY LANDED 🚨🔥";
      shortCaption = `PEAK ENERGY RIGHT HERE: "${hookQuote}" 💥`;
      longCaption = `${shortCaption}\n\nUnfiltered ${durLabel} highlight from ${keyTopic}. Turn volume up and watch that reaction again!`;
      break;
    case "engagement":
      hookLine = "Be honest — W play or total chaos? 🤔";
      shortCaption = `"${hookQuote}" — what would you do right here? 👇`;
      longCaption = `${shortCaption}\n\nHalf the comments call ${keyTopic} genius, half say pure luck. Drop your verdict after watching all ${durLabel}.`;
      break;
    case "professional":
      hookLine = `Key takeaway from ${keyTopic}`;
      shortCaption = `${keyTopic}: "${hookQuote}" — concise ${durLabel} breakdown.`;
      longCaption = `Featured clip: ${keyTopic}.\nKey moment: "${hookQuote}"\nEdited into a focused ${durLabel} vertical takeaway ready for ${platform.replace("_", " ")}.`;
      break;
  }

  return {
    id: `social-${style}-${variantIndex + 1}`,
    style,
    platform,
    hookLine: cleanTextForEmojiToggle(hookLine, includeEmojis),
    shortCaption: cleanTextForEmojiToggle(shortCaption, includeEmojis),
    longCaption: cleanTextForEmojiToggle(longCaption, includeEmojis),
    hashtags,
    ctaLine: cta,
    includeEmojis,
  };
}

export function generateSocialCaptionsForClip(params: {
  title: string;
  transcriptExcerpt: string;
  captionCues: CaptionCueOverride[];
  tags: string[];
  durationSec: number;
  isStreaming: boolean;
  platform?: SocialPlatform;
  styles?: SocialCaptionStyle[];
  includeEmojis?: boolean;
  count?: number;
}): SocialCaptionsBundle {
  const platform: SocialPlatform = params.platform ?? "tiktok";
  const includeEmojis = params.includeEmojis ?? true;
  const requestedStyles =
    params.styles && params.styles.length > 0
      ? params.styles
      : [...SOCIAL_CAPTION_STYLES];
  const targetCount = Math.max(5, Math.min(10, params.count ?? Math.max(7, requestedStyles.length)));

  const anchors = extractClipAnchors({
    title: params.title,
    transcriptExcerpt: params.transcriptExcerpt,
    captionCues: params.captionCues,
    tags: params.tags,
  });
  const hashtags = buildPlatformHashtags(platform, anchors.hashtags, params.isStreaming);

  // Cycle cleanly across requested styles so every requested count (5–10) produces distinct options
  const styleSequence: SocialCaptionStyle[] = [];
  for (let i = 0; i < targetCount; i++) {
    styleSequence.push(requestedStyles[i % requestedStyles.length]);
  }

  const items = styleSequence.map((style, idx) =>
    composeOptionByStyle({
      style,
      variantIndex: idx,
      platform,
      includeEmojis,
      hookQuote: anchors.hookQuote,
      keyTopic: anchors.keyTopic,
      durationSec: params.durationSec,
      isStreaming: params.isStreaming,
      hashtags,
    })
  );

  return {
    generatedAt: new Date().toISOString(),
    provider: "deterministic-clip-social-writer",
    platform,
    includeEmojis,
    styles: Array.from(new Set(styleSequence)),
    items,
  };
}
