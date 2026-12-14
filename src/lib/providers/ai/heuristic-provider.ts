import type { TimelineSegment } from "@/lib/analysis/chunker";
import type { RawProposedClip } from "@/lib/analysis/schema";
import type { ClipAnalysisChunkRequest, ClipAnalysisProvider } from "./types";

const HOOK_PATTERNS = [
  /\b(never|stop|secret|mistake|truth|actually|wait|why|how to|here is|most people|nobody)\b/i,
  /\?/,
  /\b\d+(\s*(percent|%|hours?|minutes?|seconds?|million|thousand|x))\b/i,
];

const INSIGHT_PATTERNS = [
  /\b(lesson|framework|rule|workflow|shift|principle|always|because|means|key|instead)\b/i,
];

const ENERGY_PATTERNS = [
  /!/,
  /\b(literally|crazy|insane|huge|wild|best|worst|shocked|finally|love|hate)\b/i,
];

const STORY_COMEDY_PATTERNS = [
  /\b(laugh|funny|story|first time|remember when|turned out|asked me|told me)\b/i,
];

function summarizeTitle(text: string): string {
  const cleaned = text
    .replace(/\[[^\]]+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const firstSentence = cleaned.split(/[.!?]/)[0]?.trim() || cleaned;
  if (firstSentence.length <= 72) {
    return firstSentence.length >= 8 ? firstSentence : `Highlight: ${cleaned.slice(0, 60)}`;
  }
  return `${firstSentence.slice(0, 69).trim()}...`;
}

function scoreSegmentWindow(
  windowSegments: TimelineSegment[]
): { score: number; tags: string[]; reason: string } {
  const firstText = windowSegments[0]?.text ?? "";
  const joined = windowSegments.map((s) => s.text).join(" ");
  const duration =
    windowSegments[windowSegments.length - 1].endSec - windowSegments[0].startSec;

  let score = 58;
  const reasons: string[] = [];
  const tags = new Set<string>();

  if (HOOK_PATTERNS.some((re) => re.test(firstText))) {
    score += 14;
    tags.add("hook");
    reasons.push("strong opening hook or tension cue");
  }
  if (INSIGHT_PATTERNS.some((re) => re.test(joined))) {
    score += 10;
    tags.add("insight");
    reasons.push("clear takeaway or actionable lesson");
  }
  if (ENERGY_PATTERNS.some((re) => re.test(joined))) {
    score += 8;
    tags.add("high energy");
    reasons.push("notable emphasis or emotional shift");
  }
  if (STORY_COMEDY_PATTERNS.some((re) => re.test(joined))) {
    score += 7;
    tags.add(joined.match(/\b(laugh|funny)\b/i) ? "funny" : "story");
    reasons.push("narrative or conversational payoff");
  }

  const speakers = new Set(
    windowSegments.map((s) => s.speaker).filter((s): s is string => Boolean(s))
  );
  if (speakers.size > 1) {
    score += 6;
    tags.add("story");
    reasons.push("multi-speaker exchange");
  }

  const wordCount = joined.split(/\s+/).filter(Boolean).length;
  const wordsPerSec = duration > 0 ? wordCount / duration : 0;
  if (wordsPerSec >= 1.8 && wordsPerSec <= 3.8) {
    score += 5;
  }

  if (duration >= 20 && duration <= 45) {
    score += 4;
  }

  if (tags.size === 0) {
    tags.add("insight");
    reasons.push("self-contained chronological segment matching target short-form pacing");
  }

  return {
    score: Math.min(97, Math.max(45, Math.round(score))),
    tags: Array.from(tags).slice(0, 4),
    reason: `Selected for ${reasons.join(", ")} (${Math.round(duration)}s span).`,
  };
}

export class HeuristicClipAnalysisProvider implements ClipAnalysisProvider {
  readonly name = "heuristic";
  readonly modelName = "local-lexical-scorer-v1";

  async proposeClipsForChunk(
    request: ClipAnalysisChunkRequest
  ): Promise<RawProposedClip[]> {
    const segments = request.chunk.segments;
    if (segments.length === 0) return [];

    const totalDuration = request.videoDurationSec;
    const minTarget = totalDuration < 45 ? Math.max(4, totalDuration * 0.35) : 15;
    const idealTarget = totalDuration < 45 ? Math.min(30, totalDuration * 0.75) : 32;
    const maxTarget = 60;

    const proposals: RawProposedClip[] = [];

    for (let i = 0; i < segments.length; i++) {
      const startSec = segments[i].startSec;
      let endIdx = i;
      while (endIdx + 1 < segments.length) {
        const nextSpan = segments[endIdx + 1].endSec - startSec;
        const currSpan = segments[endIdx].endSec - startSec;
        if (nextSpan > maxTarget) break;
        if (currSpan >= idealTarget) break;
        endIdx += 1;
      }

      const endSec = segments[endIdx].endSec;
      const span = endSec - startSec;
      if (span < minTarget || span > maxTarget) continue;

      const slice = segments.slice(i, endIdx + 1);
      const { score, tags, reason } = scoreSegmentWindow(slice);
      proposals.push({
        title: summarizeTitle(slice[0].text),
        startSec,
        endSec,
        selectionReason: reason,
        score,
        tags,
        suggestedCropMode: "CENTER",
      });
    }

    // Fallback when a single long segment exceeds bounds or spans the whole short clip
    if (proposals.length === 0 && segments.length > 0) {
      const first = segments[0];
      const last = segments[segments.length - 1];
      const clippedEnd = Math.min(last.endSec, first.startSec + maxTarget);
      if (clippedEnd - first.startSec >= 4) {
        proposals.push({
          title: summarizeTitle(first.text),
          startSec: first.startSec,
          endSec: Number(clippedEnd.toFixed(2)),
          selectionReason:
            "Continuous self-contained segment selected to cover primary spoken section.",
          score: 72,
          tags: ["insight"],
          suggestedCropMode: "CENTER",
        });
      }
    }

    return proposals;
  }
}
