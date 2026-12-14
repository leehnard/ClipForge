import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const nodeRequire = createRequire(path.resolve(process.cwd(), "package.json"));

function getFfmpegPath(): string {
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }

  try {
    const resolved = nodeRequire("ffmpeg-static") as string | null;
    if (resolved && fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Fallback to filesystem probe below
  }

  const fallbackExe = path.resolve(
    process.cwd(),
    "node_modules",
    "ffmpeg-static",
    process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"
  );
  if (fs.existsSync(fallbackExe)) {
    return fallbackExe;
  }

  throw new Error(
    `Unable to locate ffmpeg binary (checked FFMPEG_PATH, ffmpeg-static, and ${fallbackExe}).`
  );
}

function getFfprobePath(): string {
  const fromEnv = process.env.FFPROBE_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }

  try {
    const mod = nodeRequire("ffprobe-static") as { path?: string } | null;
    if (mod?.path && fs.existsSync(mod.path)) {
      return mod.path;
    }
  } catch {
    // Fallback to filesystem probe below
  }

  const archDir = process.arch === "arm64" ? "arm64" : "x64";
  const fallbackCandidates = [
    path.resolve(
      process.cwd(),
      "node_modules",
      "ffprobe-static",
      "bin",
      process.platform,
      archDir,
      process.platform === "win32" ? "ffprobe.exe" : "ffprobe"
    ),
    path.resolve(
      process.cwd(),
      "node_modules",
      "ffprobe-static",
      "bin",
      "win32",
      "x64",
      "ffprobe.exe"
    ),
  ];

  for (const candidate of fallbackCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Unable to locate ffprobe binary (checked FFPROBE_PATH, ffprobe-static, and ${fallbackCandidates.join(", ")}).`
  );
}

export const ffmpegPath: string = getFfmpegPath();
export const ffprobePath: string = getFfprobePath();

function ensureParentDir(filePath: string): void {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

export interface StandardMp4Options {
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  audioFreqHz?: number;
  silent?: boolean;
}

export function generateStandardMp4(
  outPath: string,
  opts: StandardMp4Options = {}
): string {
  const durationSec = opts.durationSec ?? 12;
  const width = opts.width ?? 1280;
  const height = opts.height ?? 720;
  const fps = opts.fps ?? 30;
  const audioFreqHz = opts.audioFreqHz ?? 440;
  const silent = opts.silent ?? false;

  ensureParentDir(outPath);

  const audioInput = silent
    ? `anullsrc=channel_layout=stereo:sample_rate=48000`
    : `sine=frequency=${audioFreqHz}:sample_rate=48000`;

  execFileSync(
    ffmpegPath,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=${width}x${height}:rate=${fps}:duration=${durationSec}`,
      "-f",
      "lavfi",
      "-t",
      String(durationSec),
      "-i",
      audioInput,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe", windowsHide: true }
  );

  return outPath;
}

export interface StreamerSplitMp4Options {
  durationSec?: number;
  fps?: number;
}

export function generateStreamerSplitMp4(
  outPath: string,
  opts: StreamerSplitMp4Options = {}
): string {
  const durationSec = opts.durationSec ?? 10;
  const fps = opts.fps ?? 30;

  ensureParentDir(outPath);

  const filterComplex = [
    `color=c=#182442:s=1280x720:r=${fps}:d=${durationSec}[bg]`,
    `color=c=#2a8f4c:s=1000x520:r=${fps}:d=${durationSec}[field]`,
    `color=c=#e6399b:s=96x96:r=${fps}:d=${durationSec}[runner]`,
    `color=c=#1e56a0:s=280x190:r=${fps}:d=${durationSec}[cam_bg]`,
    `color=c=#f2b897:s=110x120:r=${fps}:d=${durationSec}[face]`,
    `[bg][field]overlay=x=280:y=100[stage1]`,
    `[stage1][runner]overlay=x='320+mod(t*140\\,820)':y=310[stage2]`,
    `[cam_bg][face]overlay=x=85:y=35[cam]`,
    `[stage2][cam]overlay=x=0:y=270,format=yuv420p[vout]`,
  ].join(";");

  execFileSync(
    ffmpegPath,
    [
      "-y",
      "-filter_complex",
      filterComplex,
      "-f",
      "lavfi",
      "-t",
      String(durationSec),
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-map",
      "[vout]",
      "-map",
      "0:a",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe", windowsHide: true }
  );

  return outPath;
}

export function generateAudioOnlyMp4(
  outPath: string,
  opts: { durationSec?: number } = {}
): string {
  const durationSec = opts.durationSec ?? 5;
  ensureParentDir(outPath);

  execFileSync(
    ffmpegPath,
    [
      "-y",
      "-f",
      "lavfi",
      "-t",
      String(durationSec),
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-vn",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe", windowsHide: true }
  );

  return outPath;
}

export interface SubtitleCueInput {
  start: string;
  end: string;
  text: string;
}

const DEFAULT_CUES: SubtitleCueInput[] = [
  {
    start: "00:00:00,000",
    end: "00:00:03,000",
    text: "Stop spending four hours editing one video when ninety seconds hook viewers.",
  },
  {
    start: "00:00:03,000",
    end: "00:00:06,000",
    text: "Here is the exact workflow tip that cut our production time in half.",
  },
  {
    start: "00:00:06,000",
    end: "00:00:09,000",
    text: "Never start a vertical clip with a slow intro — jump straight to the key number.",
  },
  {
    start: "00:00:09,000",
    end: "00:00:12,000",
    text: "Clear audio and bold captions outperform expensive gear on mobile feeds.",
  },
];

export function generateSrtFile(
  outPath: string,
  cues: SubtitleCueInput[] = DEFAULT_CUES
): string {
  ensureParentDir(outPath);
  const blocks = cues.map(
    (cue, idx) =>
      `${idx + 1}\n${cue.start.replace(".", ",")} --> ${cue.end.replace(".", ",")}\n${cue.text}`
  );
  fs.writeFileSync(outPath, `${blocks.join("\n\n")}\n`, "utf8");
  return outPath;
}

export function generateVttFile(
  outPath: string,
  cues: SubtitleCueInput[] = DEFAULT_CUES
): string {
  ensureParentDir(outPath);
  const blocks = cues.map(
    (cue) =>
      `${cue.start.replace(",", ".")} --> ${cue.end.replace(",", ".")}\n${cue.text}`
  );
  fs.writeFileSync(outPath, `WEBVTT\n\n${blocks.join("\n\n")}\n`, "utf8");
  return outPath;
}

export function generateCorruptFile(
  outPath: string,
  content: string | Buffer = "Not a valid media container"
): string {
  ensureParentDir(outPath);
  fs.writeFileSync(outPath, content);
  return outPath;
}

export function generateEmptyFile(outPath: string): string {
  ensureParentDir(outPath);
  fs.writeFileSync(outPath, Buffer.alloc(0));
  return outPath;
}

export interface RawFfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
}

export interface RawFfprobeOutput {
  streams?: RawFfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
  };
}

export interface MediaProbeResult {
  formatName: string;
  durationSec: number;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  raw: RawFfprobeOutput;
}

function parseFrameRate(rawRate?: string): number {
  if (!rawRate) return 0;
  const parts = rawRate.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const parsed = Number(rawRate);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function probeMedia(filePath: string): MediaProbeResult {
  const stdout = execFileSync(
    ffprobePath,
    [
      "-v",
      "error",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8", windowsHide: true }
  );

  const raw = JSON.parse(stdout) as RawFfprobeOutput;
  const streams = raw.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  return {
    formatName: raw.format?.format_name ?? "",
    durationSec: Number(raw.format?.duration ?? 0),
    videoCodec: videoStream?.codec_name ?? null,
    audioCodec: audioStream?.codec_name ?? null,
    width: videoStream?.width ?? 0,
    height: videoStream?.height ?? 0,
    fps: parseFrameRate(videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate),
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    raw,
  };
}

export function sampleFrameRgb(
  videoPath: string,
  timeSec: number,
  x: number,
  y: number
): { r: number; g: number; b: number } {
  const buf = execFileSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-ss",
      timeSec.toFixed(3),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      `format=rgb24,crop=1:1:${x}:${y}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { windowsHide: true }
  );

  if (buf.length < 3) {
    throw new Error(
      `Failed to sample RGB pixel at (${x},${y}) at ${timeSec}s from ${videoPath} (got ${buf.length} bytes).`
    );
  }

  return { r: buf[0], g: buf[1], b: buf[2] };
}

export function sampleScaledFrameRgb24(
  videoPath: string,
  timeSec: number,
  width: number,
  height: number
): Buffer {
  const buf = execFileSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-ss",
      timeSec.toFixed(3),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      `scale=${width}:${height}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    {
      windowsHide: true,
      maxBuffer: Math.max(16 * 1024 * 1024, width * height * 3 + 65_536),
    }
  );

  const expectedBytes = width * height * 3;
  if (buf.length < expectedBytes) {
    throw new Error(
      `Expected at least ${expectedBytes} bytes for ${width}x${height} rgb24 frame, got ${buf.length}.`
    );
  }
  return buf;
}
