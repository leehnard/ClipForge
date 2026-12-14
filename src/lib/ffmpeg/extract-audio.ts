import { resolveFfmpegPath, runSpawnedProcess } from "./binaries";
import type { MediaMetadata } from "./probe";

export interface SpeechActivityInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export async function extractAudioTrack(
  videoPath: string,
  outputAudioPath: string,
  meta: MediaMetadata,
  options?: { signal?: AbortSignal; jobId?: string }
): Promise<void> {
  const ffmpegBin = resolveFfmpegPath();

  const args = meta.hasAudio
    ? [
        "-y",
        "-i",
        videoPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "64k",
        outputAudioPath,
      ]
    : [
        // Generate an exact-length silent audio track if source video has no audio stream
        "-y",
        "-f",
        "lavfi",
        "-i",
        `anullsrc=r=16000:cl=mono`,
        "-t",
        String(meta.durationSec),
        "-c:a",
        "libmp3lame",
        "-b:a",
        "64k",
        outputAudioPath,
      ];

  const result = await runSpawnedProcess(ffmpegBin, args, {
    timeoutMs: 300_000,
    signal: options?.signal,
    jobId: options?.jobId,
    label: "ffmpeg-extract-audio",
  });

  if (result.code !== 0) {
    throw new Error(
      `FFmpeg audio extraction failed (exit ${result.code}): ${result.stderr.slice(-400)}`
    );
  }
}

export async function convertAudioToWhisperWav(
  inputAudioOrVideoPath: string,
  outputWavPath: string,
  options?: { signal?: AbortSignal; jobId?: string }
): Promise<void> {
  const ffmpegBin = resolveFfmpegPath();
  const result = await runSpawnedProcess(
    ffmpegBin,
    [
      "-y",
      "-i",
      inputAudioOrVideoPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      outputWavPath,
    ],
    {
      timeoutMs: 300_000,
      signal: options?.signal,
      jobId: options?.jobId,
      label: "ffmpeg-whisper-wav",
    }
  );

  if (result.code !== 0) {
    throw new Error(
      `FFmpeg 16kHz WAV conversion failed (exit ${result.code}): ${result.stderr.slice(-400)}`
    );
  }
}

export async function detectSpeechIntervals(
  audioPath: string,
  totalDurationSec: number,
  options?: { signal?: AbortSignal; jobId?: string }
): Promise<SpeechActivityInterval[]> {
  const ffmpegBin = resolveFfmpegPath();
  const result = await runSpawnedProcess(
    ffmpegBin,
    [
      "-i",
      audioPath,
      "-af",
      "silencedetect=noise=-35dB:d=0.45",
      "-f",
      "null",
      "-",
    ],
    {
      timeoutMs: 120_000,
      signal: options?.signal,
      jobId: options?.jobId,
      label: "ffmpeg-silencedetect",
    }
  );

  const silences: Array<{ start: number; end: number }> = [];
  let pendingStart: number | null = null;

  for (const line of result.stderr.split(/\r?\n/)) {
    const startMatch = /silence_start:\s*([0-9.]+)/.exec(line);
    if (startMatch) {
      pendingStart = Number(startMatch[1]);
      continue;
    }
    const endMatch = /silence_end:\s*([0-9.]+)/.exec(line);
    if (endMatch) {
      const endVal = Number(endMatch[1]);
      silences.push({
        start: pendingStart !== null ? pendingStart : Math.max(0, endVal - 0.5),
        end: endVal,
      });
      pendingStart = null;
    }
  }

  if (pendingStart !== null && pendingStart < totalDurationSec) {
    silences.push({ start: pendingStart, end: totalDurationSec });
  }

  const active: SpeechActivityInterval[] = [];
  let cursor = 0;

  for (const s of silences) {
    const clampedStart = Math.max(cursor, s.start);
    if (clampedStart - cursor >= 0.6) {
      active.push({
        startSec: Number(cursor.toFixed(2)),
        endSec: Number(clampedStart.toFixed(2)),
        durationSec: Number((clampedStart - cursor).toFixed(2)),
      });
    }
    cursor = Math.max(cursor, Math.min(totalDurationSec, s.end));
  }

  if (totalDurationSec - cursor >= 0.6) {
    active.push({
      startSec: Number(cursor.toFixed(2)),
      endSec: Number(totalDurationSec.toFixed(2)),
      durationSec: Number((totalDurationSec - cursor).toFixed(2)),
    });
  }

  if (active.length === 0 && totalDurationSec > 0) {
    active.push({
      startSec: 0,
      endSec: Number(totalDurationSec.toFixed(2)),
      durationSec: Number(totalDurationSec.toFixed(2)),
    });
  }

  return active;
}
