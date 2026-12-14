import fs from "fs/promises";
import path from "path";
import { getEnv } from "@/lib/env";
import { getDecryptedApiKeys } from "@/lib/settings/store";
import { parseSubtitles } from "./srt-parser";
import type {
  TranscriptInput,
  TranscriptProvider,
  TranscriptResult,
  TranscriptSegmentInput,
} from "./types";

interface WhisperVerboseResponse {
  language?: string;
  text?: string;
  segments?: Array<{
    id?: number;
    start: number;
    end: number;
    text: string;
    avg_logprob?: number;
  }>;
}

export class OpenAiWhisperTranscriptProvider implements TranscriptProvider {
  readonly name = "openai-whisper";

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
    const { openaiApiKey } = await getDecryptedApiKeys();
    if (!openaiApiKey) {
      throw new Error(
        "OPENAI_API_KEY is required when TRANSCRIPT_PROVIDER=openai."
      );
    }

    const audioBytes = await fs.readFile(input.audioFilePath);
    if (audioBytes.byteLength > 24.5 * 1024 * 1024) {
      throw new Error(
        `Extracted audio (${(audioBytes.byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds OpenAI Whisper's 25 MB upload limit. Use Gemini Transcribe or attach an .srt/.vtt subtitle file.`
      );
    }

    const formData = new FormData();
    formData.append(
      "file",
      new Blob([audioBytes], { type: input.mimeType || "audio/mpeg" }),
      path.basename(input.audioFilePath)
    );
    formData.append("model", env.OPENAI_TRANSCRIBE_MODEL);
    formData.append("response_format", "verbose_json");
    formData.append("timestamp_granularities[]", "segment");
    if (input.language && input.language !== "auto") {
      formData.append("language", input.language);
    }

    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiApiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(
        `OpenAI transcription API failed (${response.status}): ${errBody.slice(0, 300)}`
      );
    }

    const data = (await response.json()) as WhisperVerboseResponse;
    const segments: TranscriptSegmentInput[] = (data.segments ?? [])
      .filter((s) => s.text && s.end > s.start)
      .map((s, idx) => ({
        segmentIndex: idx,
        startSec: Number(s.start.toFixed(3)),
        endSec: Number(s.end.toFixed(3)),
        text: s.text.trim(),
        speaker: null,
        confidence:
          typeof s.avg_logprob === "number"
            ? Number(Math.min(1, Math.max(0, Math.exp(s.avg_logprob))).toFixed(3))
            : null,
        provider: this.name,
      }));

    if (segments.length === 0 && data.text) {
      segments.push({
        segmentIndex: 0,
        startSec: 0,
        endSec: Number(Math.max(1, input.durationSec).toFixed(2)),
        text: data.text.trim(),
        speaker: null,
        confidence: null,
        provider: this.name,
      });
    }

    return {
      provider: this.name,
      language: data.language,
      segments,
    };
  }
}
