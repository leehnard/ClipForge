import type { TranscriptSegmentInput } from "./types";

function parseTimestampToSec(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 2) {
    const min = Number(parts[0]);
    const sec = Number(parts[1]);
    if (Number.isFinite(min) && Number.isFinite(sec)) {
      return Number((min * 60 + sec).toFixed(3));
    }
  } else if (parts.length === 3) {
    const hr = Number(parts[0]);
    const min = Number(parts[1]);
    const sec = Number(parts[2]);
    if (Number.isFinite(hr) && Number.isFinite(min) && Number.isFinite(sec)) {
      return Number((hr * 3600 + min * 60 + sec).toFixed(3));
    }
  }
  return null;
}

function cleanCueText(lines: string[]): string {
  return lines
    .join(" ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSubtitles(
  content: string,
  format: "srt" | "vtt",
  provider = "creator-subtitles"
): TranscriptSegmentInput[] {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const segments: TranscriptSegmentInput[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    if (format === "vtt" && (lines[0].startsWith("WEBVTT") || lines[0].startsWith("NOTE"))) {
      continue;
    }

    const timingLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [startRaw, endRawWithSettings] = timingLine.split("-->").map((s) => s.trim());
    if (!startRaw || !endRawWithSettings) continue;

    const endRaw = endRawWithSettings.split(/\s+/)[0];
    const startSec = parseTimestampToSec(startRaw);
    const endSec = parseTimestampToSec(endRaw);
    if (startSec === null || endSec === null || endSec <= startSec) {
      continue;
    }

    const textLines = lines.slice(timingLineIdx + 1);
    const text = cleanCueText(textLines);
    if (!text) continue;

    let speaker: string | null = null;
    const speakerMatch = /^\[([^\]]+)\]:\s*(.+)$/.exec(text);
    let finalText = text;
    if (speakerMatch) {
      speaker = speakerMatch[1].trim();
      finalText = speakerMatch[2].trim();
    }

    segments.push({
      segmentIndex: segments.length,
      startSec,
      endSec,
      text: finalText,
      speaker,
      confidence: 1,
      provider,
    });
  }

  return segments;
}
