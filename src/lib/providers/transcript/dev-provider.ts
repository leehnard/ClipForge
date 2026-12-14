import { detectSpeechIntervals } from "@/lib/ffmpeg/extract-audio";
import { createAbortError } from "@/lib/process-registry";
import { parseSubtitles } from "./srt-parser";
import type {
  TranscriptInput,
  TranscriptProvider,
  TranscriptResult,
  TranscriptSegmentInput,
} from "./types";

const TARGET_SEGMENT_SPAN_SEC = 7.5;

export class DevTranscriptProvider implements TranscriptProvider {
  readonly name = "dev-local";

  async transcribe(input: TranscriptInput): Promise<TranscriptResult> {
    if (input.signal?.aborted) {
      throw createAbortError("Dev transcription aborted.");
    }

    if (input.sidecarSubtitles) {
      const parsed = parseSubtitles(
        input.sidecarSubtitles.content,
        input.sidecarSubtitles.format,
        "creator-subtitles"
      );
      if (parsed.length > 0) {
        return {
          provider: "creator-subtitles",
          segments: parsed,
        };
      }
    }

    const intervals = await detectSpeechIntervals(
      input.audioFilePath,
      input.durationSec,
      {
        signal: input.signal,
        jobId: input.jobId,
      }
    );

    const segments: TranscriptSegmentInput[] = [];
    let index = 0;

    for (const interval of intervals) {
      let cursor = interval.startSec;
      while (cursor < interval.endSec - 0.35) {
        const nextEnd = Math.min(
          interval.endSec,
          Number((cursor + TARGET_SEGMENT_SPAN_SEC).toFixed(2))
        );
        if (nextEnd - cursor < 0.4) break;

        const spanSec = Number((nextEnd - cursor).toFixed(1));
        const label =
          index === 0
            ? `Audio segment ${index + 1} (${spanSec}s opening speech/activity window detected by FFmpeg; configure Gemini or Whisper or attach .srt/.vtt for verbatim ASR).`
            : `Audio segment ${index + 1} (${spanSec}s active audio window from ${cursor.toFixed(1)}s to ${nextEnd.toFixed(1)}s; editable in Clip Editor).`;

        segments.push({
          segmentIndex: index,
          startSec: Number(cursor.toFixed(2)),
          endSec: Number(nextEnd.toFixed(2)),
          text: label,
          speaker: "spk_1",
          confidence: null,
          provider: this.name,
        });
        index += 1;
        cursor = nextEnd;
      }
    }

    if (segments.length === 0) {
      segments.push({
        segmentIndex: 0,
        startSec: 0,
        endSec: Number(Math.max(1, input.durationSec).toFixed(2)),
        text: "Audio segment 1 (continuous audio window; editable in Clip Editor).",
        speaker: "spk_1",
        confidence: null,
        provider: this.name,
      });
    }

    return {
      provider: this.name,
      segments,
    };
  }
}
