import { createAbortError, isAbortError } from "@/lib/process-registry";
import type { VideoEncoderMode } from "@/lib/settings/types";
import { resolveFfmpegPath, runSpawnedProcess } from "./binaries";

export type HardwareH264Encoder = "h264_nvenc" | "h264_amf" | "h264_qsv";
export type ResolvedVideoEncoder = HardwareH264Encoder | "libx264";

export const HARDWARE_H264_ENCODERS: readonly HardwareH264Encoder[] = [
  "h264_nvenc",
  "h264_amf",
  "h264_qsv",
];

export interface EncoderProbeInfo {
  encoder: ResolvedVideoEncoder;
  available: boolean;
  hardware: boolean;
  reason: string;
}

export interface EncoderCapabilities {
  checkedAt: string;
  ffmpegPath: string;
  preferredHardwareEncoder: HardwareH264Encoder | null;
  encoders: Record<ResolvedVideoEncoder, EncoderProbeInfo>;
}

interface EncoderCacheState {
  ffmpegPath: string | null;
  capabilities: EncoderCapabilities | null;
  inFlight: Promise<EncoderCapabilities> | null;
  forcedForTests: boolean;
}

const globalForEncoderCache = globalThis as unknown as {
  __clipforgeEncoderCache?: EncoderCacheState;
};

function getEncoderCacheState(): EncoderCacheState {
  if (!globalForEncoderCache.__clipforgeEncoderCache) {
    globalForEncoderCache.__clipforgeEncoderCache = {
      ffmpegPath: null,
      capabilities: null,
      inFlight: null,
      forcedForTests: false,
    };
  }
  return globalForEncoderCache.__clipforgeEncoderCache;
}

export function getVideoEncoderArgs(encoder: ResolvedVideoEncoder): string[] {
  switch (encoder) {
    case "h264_nvenc":
      return [
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p4",
        "-rc",
        "vbr",
        "-cq",
        "20",
        "-b:v",
        "0",
        "-pix_fmt",
        "yuv420p",
      ];
    case "h264_amf":
      return [
        "-c:v",
        "h264_amf",
        "-usage",
        "transcoding",
        "-quality",
        "balanced",
        "-rc",
        "cqp",
        "-qp_i",
        "20",
        "-qp_p",
        "20",
        "-pix_fmt",
        "yuv420p",
      ];
    case "h264_qsv":
      return [
        "-c:v",
        "h264_qsv",
        "-preset",
        "medium",
        "-global_quality",
        "20",
        "-pix_fmt",
        "nv12",
      ];
    case "libx264":
    default:
      return [
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-preset",
        "medium",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
      ];
  }
}

async function listCompiledEncoders(
  ffmpegBin: string,
  signal?: AbortSignal
): Promise<Set<string> | null> {
  try {
    const res = await runSpawnedProcess(
      ffmpegBin,
      ["-hide_banner", "-encoders"],
      {
        timeoutMs: 5000,
        signal,
        label: "ffmpeg-list-encoders",
      }
    );
    if (res.code !== 0) return null;
    const found = new Set<string>();
    for (const enc of [...HARDWARE_H264_ENCODERS, "libx264"]) {
      if (new RegExp(`\\b${enc}\\b`).test(res.stdout)) {
        found.add(enc);
      }
    }
    return found;
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      throw err;
    }
    return null;
  }
}

async function probeSingleEncoder(
  ffmpegBin: string,
  encoder: HardwareH264Encoder,
  compiledEncoders: Set<string> | null,
  signal?: AbortSignal
): Promise<EncoderProbeInfo> {
  if (signal?.aborted) {
    throw createAbortError(`Encoder probe aborted: ${encoder}`);
  }

  if (compiledEncoders && !compiledEncoders.has(encoder)) {
    return {
      encoder,
      available: false,
      hardware: true,
      reason: `Encoder ${encoder} is not listed by FFmpeg -encoders.`,
    };
  }

  try {
    const res = await runSpawnedProcess(
      ffmpegBin,
      [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:d=0.1:r=30",
        "-frames:v",
        "2",
        ...getVideoEncoderArgs(encoder),
        "-f",
        "null",
        "-",
      ],
      {
        timeoutMs: 8000,
        signal,
        label: `ffmpeg-probe-${encoder}`,
      }
    );

    if (res.code === 0) {
      return {
        encoder,
        available: true,
        hardware: true,
        reason: "Hardware encoder verified via synthetic encode.",
      };
    }

    const detail = res.stderr.trim().slice(-240);
    return {
      encoder,
      available: false,
      hardware: true,
      reason: detail || `Synthetic encode failed with exit code ${res.code}.`,
    };
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      throw err;
    }
    return {
      encoder,
      available: false,
      hardware: true,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getEncoderCapabilities(options?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<EncoderCapabilities> {
  if (options?.signal?.aborted) {
    throw createAbortError("Encoder capability probe aborted.");
  }

  const cache = getEncoderCacheState();
  if (cache.forcedForTests && cache.capabilities && !options?.forceRefresh) {
    return cache.capabilities;
  }

  const ffmpegBin = resolveFfmpegPath();

  if (
    !options?.forceRefresh &&
    cache.capabilities &&
    cache.ffmpegPath === ffmpegBin
  ) {
    return cache.capabilities;
  }

  if (
    !options?.forceRefresh &&
    cache.inFlight &&
    cache.ffmpegPath === ffmpegBin
  ) {
    return cache.inFlight;
  }

  const probePromise = (async (): Promise<EncoderCapabilities> => {
    const compiled = await listCompiledEncoders(ffmpegBin, options?.signal);

    const results: EncoderProbeInfo[] = [];
    for (const encoder of HARDWARE_H264_ENCODERS) {
      results.push(
        await probeSingleEncoder(ffmpegBin, encoder, compiled, options?.signal)
      );
    }

    const nvenc = results.find((r) => r.encoder === "h264_nvenc")!;
    const amf = results.find((r) => r.encoder === "h264_amf")!;
    const qsv = results.find((r) => r.encoder === "h264_qsv")!;

    const preferredHardwareEncoder =
      HARDWARE_H264_ENCODERS.find(
        (enc) => results.find((r) => r.encoder === enc)?.available
      ) ?? null;

    const capabilities: EncoderCapabilities = {
      checkedAt: new Date().toISOString(),
      ffmpegPath: ffmpegBin,
      preferredHardwareEncoder,
      encoders: {
        h264_nvenc: nvenc,
        h264_amf: amf,
        h264_qsv: qsv,
        libx264: {
          encoder: "libx264",
          available: true,
          hardware: false,
          reason: "Software CPU encoder (libx264) always available as fallback.",
        },
      },
    };

    cache.ffmpegPath = ffmpegBin;
    cache.capabilities = capabilities;
    cache.forcedForTests = false;
    return capabilities;
  })();

  cache.ffmpegPath = ffmpegBin;
  cache.inFlight = probePromise;

  try {
    return await probePromise;
  } finally {
    if (cache.inFlight === probePromise) {
      cache.inFlight = null;
    }
  }
}

export function getCachedEncoderCapabilities(): EncoderCapabilities | null {
  return getEncoderCacheState().capabilities;
}

export function selectVideoEncoder(
  preference: VideoEncoderMode,
  caps: EncoderCapabilities
): { encoder: ResolvedVideoEncoder; fallbackReason?: string } {
  if (preference === "libx264") {
    return { encoder: "libx264" };
  }

  if (preference === "auto") {
    for (const hw of HARDWARE_H264_ENCODERS) {
      if (caps.encoders[hw]?.available) {
        return { encoder: hw };
      }
    }
    return { encoder: "libx264" };
  }

  const requested = caps.encoders[preference];
  if (requested?.available) {
    return { encoder: preference };
  }

  return {
    encoder: "libx264",
    fallbackReason: `Requested encoder ${preference} is unavailable (${requested?.reason ?? "not runnable"}); falling back to libx264.`,
  };
}

export function resetEncoderCapabilitiesForTests(): void {
  const cache = getEncoderCacheState();
  cache.ffmpegPath = null;
  cache.capabilities = null;
  cache.inFlight = null;
  cache.forcedForTests = false;
}

export function setEncoderCapabilitiesForTests(
  capabilities: EncoderCapabilities | null
): void {
  const cache = getEncoderCacheState();
  if (!capabilities) {
    resetEncoderCapabilitiesForTests();
    return;
  }
  cache.ffmpegPath = capabilities.ffmpegPath;
  cache.capabilities = capabilities;
  cache.inFlight = null;
  cache.forcedForTests = true;
}
