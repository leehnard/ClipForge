import type { TimelineSegment } from "./chunker";
import type { RawProposedClip } from "./schema";

export interface ValidatedClipCandidate {
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptExcerpt: string;
  selectionReason: string;
  score: number;
  tags: string[];
  suggestedCropMode: "AUTO" | "CENTER" | "LEFT" | "RIGHT";
}

export interface ValidationOptions {
  videoDurationSec: number;
  minClipSec?: number;
  maxClipSec?: number;
  maxCandidates?: number;
  maxOverlapRatio?: number;
}

export function extractTranscriptExcerpt(
  segments: TimelineSegment[],
  startSec: number,
  endSec: number
): string {
  const overlapping = segments
    .filter((seg) => seg.endSec > startSec && seg.startSec < endSec)
    .sort((a, b) => a.startSec - b.startSec);

  return overlapping
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function calculateOverlapRatio(
  a: { startSec: number; endSec: number },
  b: { startSec: number; endSec: number }
): number {
  const overlapStart = Math.max(a.startSec, b.startSec);
  const overlapEnd = Math.min(a.endSec, b.endSec);
  if (overlapEnd <= overlapStart) return 0;

  const overlapLen = overlapEnd - overlapStart;
  const minDuration = Math.min(
    Math.max(0.01, a.endSec - a.startSec),
    Math.max(0.01, b.endSec - b.startSec)
  );
  return Number((overlapLen / minDuration).toFixed(4));
}

function snapTimestampToSegments(
  targetSec: number,
  segments: TimelineSegment[],
  edge: "start" | "end",
  maxSnapSec = 2.0
): number {
  let best = targetSec;
  let bestDelta = maxSnapSec + 0.001;
  for (const seg of segments) {
    const boundary = edge === "start" ? seg.startSec : seg.endSec;
    const delta = Math.abs(boundary - targetSec);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = boundary;
    }
  }
  return Number(best.toFixed(2));
}

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, " ");
}

export function validateAndGroundCandidates(
  rawClips: RawProposedClip[],
  segments: TimelineSegment[],
  options: ValidationOptions
): ValidatedClipCandidate[] {
  if (segments.length === 0 || options.videoDurationSec <= 0) {
    return [];
  }

  const defaultMin = options.minClipSec ?? 15;
  const maxClip = options.maxClipSec ?? 60;
  // Gracefully support very short uploaded test clips (<45s) while enforcing 15-60s by default on normal videos.
  const effectiveMin =
    options.videoDurationSec < 45
      ? Math.min(defaultMin, Math.max(4, Number((options.videoDurationSec * 0.35).toFixed(1))))
      : defaultMin;

  const validated: ValidatedClipCandidate[] = [];

  for (const raw of rawClips) {
    if (!Number.isFinite(raw.startSec) || !Number.isFinite(raw.endSec)) {
      continue;
    }

    const clampedStart = Math.max(0, Math.min(raw.startSec, options.videoDurationSec));
    const clampedEnd = Math.max(0, Math.min(raw.endSec, options.videoDurationSec));
    if (clampedEnd <= clampedStart) continue;

    let startSec = snapTimestampToSegments(clampedStart, segments, "start");
    let endSec = snapTimestampToSegments(clampedEnd, segments, "end");
    if (endSec <= startSec) {
      startSec = Number(clampedStart.toFixed(2));
      endSec = Number(clampedEnd.toFixed(2));
    }

    const durationSec = Number((endSec - startSec).toFixed(2));
    if (durationSec < effectiveMin || durationSec > maxClip) {
      continue;
    }

    // Ground excerpt strictly from persisted transcript segments; never trust model-invented text.
    const transcriptExcerpt = extractTranscriptExcerpt(segments, startSec, endSec);
    if (!transcriptExcerpt) {
      continue;
    }

    const uniqueTags = Array.from(
      new Set(raw.tags.map(normalizeTag).filter(Boolean))
    ).slice(0, 5);

    validated.push({
      title: raw.title.trim().slice(0, 120),
      startSec,
      endSec,
      durationSec,
      transcriptExcerpt,
      selectionReason: raw.selectionReason.trim(),
      score: Math.round(Math.min(100, Math.max(0, raw.score))),
      tags: uniqueTags.length > 0 ? uniqueTags : ["insight"],
      suggestedCropMode: raw.suggestedCropMode,
    });
  }

  return deduplicateOverlappingCandidates(validated, options);
}

export function deduplicateOverlappingCandidates(
  candidates: ValidatedClipCandidate[],
  options?: Pick<ValidationOptions, "maxCandidates" | "maxOverlapRatio">
): ValidatedClipCandidate[] {
  const maxCandidates = options?.maxCandidates ?? 15;
  const maxOverlapRatio = options?.maxOverlapRatio ?? 0.45;

  const ranked = [...candidates].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.startSec - b.startSec;
  });

  const selected: ValidatedClipCandidate[] = [];

  for (const candidate of ranked) {
    if (selected.length >= maxCandidates) break;

    let conflict = false;
    for (const existing of selected) {
      const ratio = calculateOverlapRatio(candidate, existing);
      if (ratio > 0.7) {
        conflict = true;
        break;
      }
      if (ratio > maxOverlapRatio) {
        const sharesPrimaryTag = candidate.tags.some((t) =>
          existing.tags.includes(t)
        );
        if (sharesPrimaryTag) {
          conflict = true;
          break;
        }
      }
    }

    if (!conflict) {
      selected.push(candidate);
    }
  }

  return selected.sort((a, b) => a.startSec - b.startSec);
}
