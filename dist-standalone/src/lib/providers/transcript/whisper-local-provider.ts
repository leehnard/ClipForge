import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  resolveWhisperCliPath,
  runSpawnedProcess,
} from "@/lib/ffmpeg/binaries";
import { convertAudioToWhisperWav } from "@/lib/ffmpeg/extract-audio";
import { createServiceLogger } from "@/lib/logger";
import { createAbortError } from "@/lib/process-registry";
import { getRuntimeSettings } from "@/lib/settings/store";
import { DevTranscriptProvider } from "./dev-provider";
import { parseSubtitles } from "./srt-parser";
import type {
  TranscriptInput,
  TranscriptProvider,
  TranscriptResult,
  TranscriptSegmentInput,
  TranscriptWord,
} from "./types";
import { findBestDownloadedWhisperModel } from "./whisper-models";

const log = createServiceLogger("whisper-local");

interface WhisperJsonToken {
  text?: string;
  timestamps?: { from?: string; to?: string };
  offsets?: { from?: number; to?: number };
}

interface WhisperJsonSegment {
  timestamps?: { from?: string; to?: string };
  offsets?: { from?: number; to?: number };
  text?: string;
  tokens?: WhisperJsonToken[];
}

interface WhisperJsonPayload {
  result?: { language?: string };
  transcription?: WhisperJsonSegment[];
}

function parseWhisperTimestampStr(raw: string | undefined): number | null {
  if (!raw || typeof raw !== "string") return null;
  const match = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{2,3})$/.exec(raw.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3]);
  const msRaw = match[4].padEnd(3, "0");
  const ms = Number(msRaw);
  return hh * 3600 + mm * 60 + ss + ms / 1000;
}

function resolveTimeSec(
  offsetsVal: number | undefined,
  tsVal: string | undefined
): number | null {
  if (typeof offsetsVal === "number" && Number.isFinite(offsetsVal)) {
    return Math.max(0, offsetsVal / 1000);
  }
  return parseWhisperTimestampStr(tsVal);
}

function isControlOrBlankToken(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^\[_[^\]]+\]$/.test(trimmed)) return true;
  if (
    /^\[(?:BLANK_AUDIO|MUSIC|APPLAUSE|LAUGHTER|SILENCE|INAUDIBLE)\]$/i.test(
      trimmed
    )
  ) {
    return true;
  }
  if (/^\((?:music|applause|laughter|silence|inaudible)\)$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function clampSec(val: number, durationSec: number): number {
  const rounded = Number(Math.max(0, val).toFixed(3));
  if (durationSec > 0) {
    return Number(Math.min(durationSec, rounded).toFixed(3));
  }
  return rounded;
}

function buildFallbackWords(
  text: string,
  startSec: number,
  endSec: number
): TranscriptWord[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const totalSpan = Math.max(0.1, endSec - startSec);
  const step = totalSpan / tokens.length;
  return tokens.map((token, idx) => ({
    text: token,
    startSec: Number((startSec + idx * step).toFixed(3)),
    endSec: Number((startSec + (idx + 1) * step).toFixed(3)),
    speaker: "spk_1",
  }));
}

export function parseWhisperJsonOutput(
  rawJson: unknown,
  durationSec = 0
): TranscriptSegmentInput[] {
  if (!rawJson || typeof rawJson !== "object") {
    return [];
  }

  const payload = rawJson as WhisperJsonPayload;
  const items = Array.isArray(payload.transcription)
    ? payload.transcription
    : [];

  const segments: TranscriptSegmentInput[] = [];

  for (const item of items) {
    const rawSegText = typeof item.text === "string" ? item.text.trim() : "";
    if (rawSegText && isControlOrBlankToken(rawSegText)) {
      continue;
    }

    const segStartRaw =
      resolveTimeSec(item.offsets?.from, item.timestamps?.from) ?? 0;
    const segEndRaw =
      resolveTimeSec(item.offsets?.to, item.timestamps?.to) ??
      segStartRaw + 0.5;
    const segStart = clampSec(segStartRaw, durationSec);
    const segEnd = Math.max(
      Number((segStart + 0.05).toFixed(3)),
      clampSec(segEndRaw, durationSec)
    );

    const words: TranscriptWord[] = [];
    if (Array.isArray(item.tokens) && item.tokens.length > 0) {
      for (const tok of item.tokens) {
        const rawTokText = typeof tok.text === "string" ? tok.text : "";
        if (!rawTokText || isControlOrBlankToken(rawTokText)) {
          continue;
        }

        const startsWithSpace = /^\s/.test(rawTokText);
        const cleanTok = rawTokText.trim();
        if (!cleanTok) continue;

        const wStartRaw =
          resolveTimeSec(tok.offsets?.from, tok.timestamps?.from) ?? segStart;
        const wEndRaw =
          resolveTimeSec(tok.offsets?.to, tok.timestamps?.to) ??
          wStartRaw + 0.08;
        const wStart = clampSec(wStartRaw, durationSec);
        const wEnd = Math.max(
          Number((wStart + 0.04).toFixed(3)),
          clampSec(wEndRaw, durationSec)
        );

        const isPunctuationOnly = /^[.,!?;:'"’”)\]%]+$/.test(cleanTok);
        if (words.length > 0 && (!startsWithSpace || isPunctuationOnly)) {
          const prev = words[words.length - 1];
          prev.text = `${prev.text}${cleanTok}`;
          prev.endSec = Math.max(prev.endSec, wEnd);
        } else {
          words.push({
            text: cleanTok,
            startSec: wStart,
            endSec: wEnd,
            speaker: "spk_1",
          });
        }
      }
    }

    const cleanedText =
      words.length > 0
        ? words
            .map((w) => w.text)
            .join(" ")
            .replace(/\s+([.,!?;:])/g, "$1")
            .trim()
        : rawSegText.replace(/\[_[^\]]+\]/g, "").trim();

    if (!cleanedText || isControlOrBlankToken(cleanedText)) {
      continue;
    }

    const finalWords =
      words.length > 0 ? words : buildFallbackWords(cleanedText, segStart, segEnd);

    segments.push({
      segmentIndex: segments.length,
      startSec: finalWords[0]?.startSec ?? segStart,
      endSec: Math.max(
        segEnd,
        finalWords[finalWords.length - 1]?.endSec ?? segEnd
      ),
      text: cleanedText,
      speaker: "spk_1",
      confidence: 0.95,
      words: finalWords,
      provider: "whisper-local",
    });
  }

  return segments;
}

export class WhisperLocalTranscriptProvider implements TranscriptProvider {
  readonly name = "whisper-local";

  async transcribe(input: TranscriptInput): Promise<TranscriptResult> {
    if (input.signal?.aborted) {
      throw createAbortError("Whisper local transcription aborted.");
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

    const settings = await getRuntimeSettings();
    const whisperBin = resolveWhisperCliPath();
    const model = findBestDownloadedWhisperModel(settings.whisperModel);

    if (!whisperBin || !model) {
      log.warn({
        event: "whisper_local.fallback_dev",
        hasBinary: Boolean(whisperBin),
        hasModel: Boolean(model),
        preferredModel: settings.whisperModel,
      });
      return new DevTranscriptProvider().transcribe(input);
    }

    const workDir = await fsp.mkdtemp(
      path.join(os.tmpdir(), "clipforge-whisper-")
    );

    try {
      const wavPath = path.join(workDir, "audio-16k.wav");
      const outPrefix = path.join(workDir, "transcript");
      const outJsonPath = `${outPrefix}.json`;

      await convertAudioToWhisperWav(input.audioFilePath, wavPath, {
        signal: input.signal,
        jobId: input.jobId,
      });

      const args = [
        "-m",
        model.filePath,
        "-f",
        wavPath,
        "-ojf",
        "-of",
        outPrefix,
        "-ml",
        "1",
      ];

      const lang = input.language?.trim().toLowerCase();
      if (lang && lang !== "auto") {
        args.push("-l", lang);
      }

      const cliCwd = path.isAbsolute(whisperBin)
        ? path.dirname(whisperBin)
        : undefined;

      const res = await runSpawnedProcess(whisperBin, args, {
        cwd: cliCwd,
        timeoutMs: 600_000,
        signal: input.signal,
        jobId: input.jobId,
        label: "whisper-cli",
      });

      if (res.code !== 0) {
        throw new Error(
          `whisper-cli exited with code ${res.code}: ${res.stderr.slice(-400)}`
        );
      }

      const rawJsonText = await fsp.readFile(outJsonPath, "utf8");
      const parsedJson = JSON.parse(rawJsonText) as WhisperJsonPayload;
      const segments = parseWhisperJsonOutput(parsedJson, input.durationSec);

      if (segments.length === 0) {
        log.warn({
          event: "whisper_local.empty_segments_fallback",
          modelId: model.modelId,
        });
        return new DevTranscriptProvider().transcribe(input);
      }

      return {
        provider: this.name,
        language:
          parsedJson.result?.language ??
          (lang && lang !== "auto" ? lang : undefined),
        segments,
      };
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
