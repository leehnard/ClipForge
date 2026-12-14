import { GoogleGenAI } from "@google/genai";
import { getEnv } from "@/lib/env";
import { getDecryptedApiKeys } from "@/lib/settings/store";
import { parseSubtitles } from "./srt-parser";
import type {
  TranscriptInput,
  TranscriptProvider,
  TranscriptResult,
  TranscriptSegmentInput,
  TranscriptWord,
} from "./types";

function parseOffsetSeconds(offset?: string): number | null {
  if (!offset) return null;
  const trimmed = offset.trim();
  if (trimmed.endsWith("s")) {
    const val = Number(trimmed.slice(0, -1));
    return Number.isFinite(val) ? Number(val.toFixed(3)) : null;
  }
  const val = Number(trimmed);
  return Number.isFinite(val) ? Number(val.toFixed(3)) : null;
}

export function groupWordsIntoSegments(
  words: TranscriptWord[],
  provider: string,
  maxSegmentSec = 7.5
): TranscriptSegmentInput[] {
  const segments: TranscriptSegmentInput[] = [];
  let bucket: TranscriptWord[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    const text = bucket
      .map((w) => w.text.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+([,.!?;:])/g, "$1");
    if (text) {
      segments.push({
        segmentIndex: segments.length,
        startSec: first.startSec,
        endSec: Math.max(first.startSec + 0.2, last.endSec),
        text,
        speaker: first.speaker ?? null,
        confidence: null,
        words: bucket,
        provider,
      });
    }
    bucket = [];
  };

  for (const w of words) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const speakerChanged = Boolean(w.speaker && prev.speaker && w.speaker !== prev.speaker);
      const pauseGap = w.startSec - prev.endSec > 1.0;
      const spanTooLong = w.endSec - bucket[0].startSec >= maxSegmentSec;
      const endsSentence = /[.!?]$/.test(prev.text.trim()) && w.startSec - bucket[0].startSec >= 2.5;
      if (speakerChanged || pauseGap || spanTooLong || endsSentence) {
        flush();
      }
    }
    bucket.push(w);
  }
  flush();

  return segments;
}

export class GeminiTranscriptProvider implements TranscriptProvider {
  readonly name = "gemini-transcribe";

  async transcribe(input: TranscriptInput): Promise<TranscriptResult> {
    if (input.sidecarSubtitles) {
      const parsed = parseSubtitles(
        input.sidecarSubtitles.content,
        input.sidecarSubtitles.format,
        "creator-subtitles"
      );
      if (parsed.length > 0) {
        return { provider: "creator-subtitles", segments: parsed };
      }
    }

    const env = getEnv();
    const { geminiApiKey } = await getDecryptedApiKeys();
    if (!geminiApiKey) {
      throw new Error(
        "GEMINI_API_KEY is required when TRANSCRIPT_PROVIDER=gemini."
      );
    }

    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: { apiVersion: "v1beta" },
    });

    const uploaded = await ai.files.upload({
      file: input.audioFilePath,
      config: { mimeType: input.mimeType || "audio/mp3" },
    });

    try {
      const interaction = await ai.interactions.create({
        model: env.GEMINI_TRANSCRIBE_MODEL,
        input: [
          {
            type: "audio",
            uri: uploaded.uri,
            mime_type: (uploaded.mimeType || "audio/mp3") as "audio/mp3",
          },
        ],
        generation_config: {
          transcription_config: {
            mode: {
              type: "verbatim",
              diarization_mode: "speaker",
              timestamp_granularities: ["word"],
            },
            ...(input.language && input.language !== "auto"
              ? { language_codes: [input.language] }
              : {}),
          },
        },
        store: false,
      });

      const words: TranscriptWord[] = [];
      for (const step of interaction.steps ?? []) {
        if (step.type !== "model_output") continue;
        for (const content of step.content ?? []) {
          if (content.type !== "text") continue;
          for (const annotation of content.annotations ?? []) {
            if (annotation.type === "word_info" && annotation.text) {
              const startSec = parseOffsetSeconds(annotation.start_offset);
              const endSec = parseOffsetSeconds(annotation.end_offset);
              if (startSec !== null && endSec !== null) {
                words.push({
                  text: annotation.text,
                  startSec,
                  endSec,
                  speaker: annotation.speaker,
                });
              }
            }
          }
        }
      }

      if (words.length > 0) {
        return {
          provider: this.name,
          segments: groupWordsIntoSegments(words, this.name),
        };
      }

      const plainText = (interaction.output_text ?? "").trim();
      if (!plainText) {
        throw new Error("Gemini transcription returned no transcript text.");
      }

      return {
        provider: this.name,
        segments: [
          {
            segmentIndex: 0,
            startSec: 0,
            endSec: Number(Math.max(1, input.durationSec).toFixed(2)),
            text: plainText,
            speaker: "spk_1",
            confidence: null,
            provider: this.name,
          },
        ],
      };
    } finally {
      if (uploaded.name) {
        await ai.files.delete({ name: uploaded.name }).catch(() => undefined);
      }
    }
  }
}
