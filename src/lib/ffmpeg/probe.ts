import { resolveFfprobePath, runSpawnedProcess } from "./binaries";

export interface MediaMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
}

interface RawFfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  sample_rate?: string;
  channels?: number;
}

interface RawFfprobeOutput {
  streams?: RawFfprobeStream[];
  format?: {
    duration?: string;
  };
}

function parseFrameRate(raw?: string): number | null {
  if (!raw) return null;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const direct = Number(raw);
  return Number.isFinite(direct) && direct > 0 ? Number(direct.toFixed(3)) : null;
}

export async function probeMediaFile(
  filePath: string,
  options?: { allowAudioOnly?: boolean; signal?: AbortSignal; jobId?: string }
): Promise<MediaMetadata> {
  const allowAudioOnly = options?.allowAudioOnly ?? false;
  const ffprobeBin = resolveFfprobePath();
  const result = await runSpawnedProcess(
    ffprobeBin,
    ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
    {
      timeoutMs: 30_000,
      signal: options?.signal,
      jobId: options?.jobId,
      label: "ffprobe-inspect",
    }
  );

  if (result.code !== 0) {
    throw new Error(
      `Failed to inspect media file with ffprobe (exit ${result.code}): ${result.stderr.slice(0, 300)}`
    );
  }

  let parsed: RawFfprobeOutput;
  try {
    parsed = JSON.parse(result.stdout) as RawFfprobeOutput;
  } catch {
    throw new Error("ffprobe returned invalid JSON metadata.");
  }

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");
  const hasVideo = Boolean(videoStream && videoStream.width && videoStream.height);

  if (!allowAudioOnly && !hasVideo) {
    throw new Error("Uploaded file does not contain a valid video stream.");
  }

  if (allowAudioOnly && !audioStream) {
    throw new Error("Uploaded file does not contain a valid audio stream.");
  }

  const rawDuration =
    Number(parsed.format?.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
    throw new Error(
      allowAudioOnly
        ? "Unable to determine valid positive duration for audio file."
        : "Unable to determine valid positive duration for video file."
    );
  }

  return {
    durationSec: Number(rawDuration.toFixed(3)),
    width: hasVideo ? videoStream!.width! : 0,
    height: hasVideo ? videoStream!.height! : 0,
    fps: hasVideo
      ? parseFrameRate(videoStream!.avg_frame_rate || videoStream!.r_frame_rate)
      : null,
    videoCodec: hasVideo ? (videoStream!.codec_name ?? null) : null,
    audioCodec: audioStream?.codec_name ?? null,
    audioSampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : null,
    audioChannels: audioStream?.channels ?? null,
    hasVideo,
    hasAudio: Boolean(audioStream),
  };
}

export async function probeAudioFile(
  filePath: string,
  options?: { signal?: AbortSignal; jobId?: string }
): Promise<MediaMetadata> {
  return probeMediaFile(filePath, {
    allowAudioOnly: true,
    signal: options?.signal,
    jobId: options?.jobId,
  });
}
