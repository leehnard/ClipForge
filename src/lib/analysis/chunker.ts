export interface TimelineSegment {
  segmentIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string | null;
}

export interface TranscriptChunk {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  segments: TimelineSegment[];
}

export interface ChunkerOptions {
  chunkDurationSec?: number;
  overlapSec?: number;
}

export function chunkTranscriptSegments(
  segments: TimelineSegment[],
  options?: ChunkerOptions
): TranscriptChunk[] {
  if (segments.length === 0) return [];

  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
  const chunkDuration = Math.max(30, options?.chunkDurationSec ?? 300);
  const overlap = Math.min(chunkDuration / 2, Math.max(0, options?.overlapSec ?? 30));
  const step = chunkDuration - overlap;

  const minStart = sorted[0].startSec;
  const maxEnd = sorted[sorted.length - 1].endSec;

  if (maxEnd - minStart <= chunkDuration) {
    return [
      {
        chunkIndex: 0,
        startSec: minStart,
        endSec: maxEnd,
        segments: sorted,
      },
    ];
  }

  const chunks: TranscriptChunk[] = [];
  let windowStart = minStart;

  while (windowStart < maxEnd) {
    const windowEnd = windowStart + chunkDuration;
    const inWindow = sorted.filter(
      (s) => s.endSec > windowStart && s.startSec < windowEnd
    );

    if (inWindow.length > 0) {
      chunks.push({
        chunkIndex: chunks.length,
        startSec: inWindow[0].startSec,
        endSec: inWindow[inWindow.length - 1].endSec,
        segments: inWindow,
      });
    }

    if (windowEnd >= maxEnd) break;
    windowStart += step;
  }

  return chunks;
}
