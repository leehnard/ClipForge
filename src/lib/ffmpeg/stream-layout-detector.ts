import type {
  AspectRatio,
  GameplayTrackPoint,
  NormalizedRect,
  ReframeMode,
  StreamLayoutConfig,
  SubjectTrackFrame,
  TrackingMetrics,
} from "@/lib/validation/clip";
import { resolveAspectRatioDimensions } from "./crop";
import { resolveFfmpegPath, runSpawnedBufferProcess } from "./binaries";

const SAMPLE_W = 160;
const SAMPLE_H = 90;

export interface WebcamDetectionResult {
  found: boolean;
  confidence: number;
  side: "left" | "right" | "custom";
  rect: NormalizedRect;
  reason: string;
}

export interface StreamLayoutDetectionResult {
  isStreamingLayout: boolean;
  contentType: "streaming_gameplay" | "standard";
  confidence: number;
  webcamSide: "left" | "right" | "custom";
  webcamRect: NormalizedRect;
  gameplayRect: NormalizedRect;
  splitRatio: number;
  gameplayTrack: GameplayTrackPoint[];
  subjectTrack: SubjectTrackFrame[];
  trackingMetrics: TrackingMetrics;
  suggestedBeatTimestampsSec: number[];
  reason: string;
  suggestedStreamLayout: StreamLayoutConfig | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round3(v: number): number {
  return Number(v.toFixed(3));
}

function rectIntersectionArea(a: NormalizedRect, b: NormalizedRect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

export function computeAreaInsideCropPct(
  subjectBox: NormalizedRect,
  cropBox: NormalizedRect
): number {
  const area = Math.max(1e-6, subjectBox.width * subjectBox.height);
  const inter = rectIntersectionArea(subjectBox, cropBox);
  return Number(clamp((inter / area) * 100, 0, 100).toFixed(1));
}

export function detectSceneCutsAndPeaks(params: {
  frames: Uint8Array[];
  timestamps: number[];
  width: number;
  height: number;
  webcamRect?: NormalizedRect;
  hasWebcam?: boolean;
}): {
  sceneCutIndices: Set<number>;
  sceneCutTimesSec: number[];
  reactionPeakTimesSec: number[];
} {
  const { frames, timestamps, width, height, webcamRect, hasWebcam } = params;
  const sceneCutIndices = new Set<number>();
  const sceneCutTimesSec: number[] = [];
  const reactionPeakTimesSec: number[] = [];

  if (frames.length < 3) {
    return { sceneCutIndices, sceneCutTimesSec, reactionPeakTimesSec };
  }

  const camX1 =
    hasWebcam && webcamRect ? Math.floor(webcamRect.x * width) : -1;
  const camX2 =
    hasWebcam && webcamRect
      ? Math.ceil((webcamRect.x + webcamRect.width) * width)
      : -1;
  const camY1 =
    hasWebcam && webcamRect ? Math.floor(webcamRect.y * height) : -1;
  const camY2 =
    hasWebcam && webcamRect
      ? Math.ceil((webcamRect.y + webcamRect.height) * height)
      : -1;

  const gameSad: number[] = [0];
  const camSad: number[] = [0];

  for (let f = 1; f < frames.length; f++) {
    const cur = frames[f];
    const prev = frames[f - 1];
    let gSum = 0;
    let gCnt = 0;
    let cSum = 0;
    let cCnt = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 3;
        const d =
          (Math.abs(cur[p] - prev[p]) +
            Math.abs(cur[p + 1] - prev[p + 1]) +
            Math.abs(cur[p + 2] - prev[p + 2])) /
          3;
        if (hasWebcam && x >= camX1 && x < camX2 && y >= camY1 && y < camY2) {
          cSum += d;
          cCnt++;
        } else {
          gSum += d;
          gCnt++;
        }
      }
    }
    gameSad.push(gCnt > 0 ? gSum / gCnt : 0);
    camSad.push(cCnt > 0 ? cSum / cCnt : 0);
  }

  const sortedG = [...gameSad.slice(1)].sort((a, b) => a - b);
  const medianG = sortedG[Math.floor(sortedG.length / 2)] ?? 0;

  let lastCutSec = -10;
  for (let f = 1; f < frames.length; f++) {
    const t = timestamps[f] ?? f;
    if (
      gameSad[f] >= Math.max(22, medianG * 2.5) &&
      t - lastCutSec >= 1.0
    ) {
      sceneCutIndices.add(f);
      sceneCutTimesSec.push(round3(t));
      lastCutSec = t;
    }
  }

  const peakSeries = gameSad.map((g, i) => (hasWebcam ? g * 0.45 + camSad[i] * 0.8 : g));
  const sortedP = [...peakSeries.slice(1)].sort((a, b) => a - b);
  const p75 = sortedP[Math.floor(sortedP.length * 0.75)] ?? 0;

  let lastPeakSec = -10;
  for (let f = 1; f < frames.length - 1; f++) {
    const t = timestamps[f] ?? f;
    if (
      t >= 0.8 &&
      peakSeries[f] >= Math.max(8, p75) &&
      peakSeries[f] >= peakSeries[f - 1] &&
      peakSeries[f] >= peakSeries[f + 1] &&
      t - lastPeakSec >= 1.8
    ) {
      reactionPeakTimesSec.push(round3(t));
      lastPeakSec = t;
    }
  }

  return { sceneCutIndices, sceneCutTimesSec, reactionPeakTimesSec };
}

export async function sampleRgbFrames(params: {
  videoPath: string;
  startSec: number;
  durationSec: number;
  frameCount: number;
  width?: number;
  height?: number;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  frames: Uint8Array[];
  timestamps: number[];
  width: number;
  height: number;
}> {
  const width = params.width ?? SAMPLE_W;
  const height = params.height ?? SAMPLE_H;
  const safeStart = Math.max(0, params.startSec);
  const safeDur = Math.max(1, params.durationSec);
  const count = clamp(Math.round(params.frameCount), 2, 64);
  const fpsVal = Number((count / safeDur).toFixed(4));
  const ffmpegBin = resolveFfmpegPath();

  const args = [
    "-v",
    "error",
    "-ss",
    safeStart.toFixed(3),
    "-t",
    safeDur.toFixed(3),
    "-i",
    params.videoPath,
    "-vf",
    `fps=${fpsVal},scale=${width}:${height}:flags=area`,
    "-frames:v",
    String(count),
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  ];

  const spawned = await runSpawnedBufferProcess(ffmpegBin, args, {
    timeoutMs: 30_000,
    signal: params.signal,
    jobId: params.jobId,
    label: "ffmpeg-sample-frames",
  });
  if (spawned.code !== 0 && spawned.stdout.length === 0) {
    throw new Error(
      `FFmpeg frame sampling failed (exit ${spawned.code}): ${spawned.stderr.slice(-300)}`
    );
  }
  const buffer = spawned.stdout;

  const frameSize = width * height * 3;
  const actualCount = Math.floor(buffer.length / frameSize);
  const frames: Uint8Array[] = [];
  const timestamps: number[] = [];

  for (let i = 0; i < actualCount; i++) {
    const start = i * frameSize;
    frames.push(buffer.subarray(start, start + frameSize));
    const relTs =
      actualCount <= 1 ? 0 : Number(((i / Math.max(1, actualCount - 1)) * safeDur).toFixed(2));
    timestamps.push(relTs);
  }

  return { frames, timestamps, width, height };
}

export function detectLetterboxMargins(
  frames: Uint8Array[],
  width: number,
  height: number
): { top: number; bottom: number } {
  if (frames.length === 0) return { top: 0, bottom: 0 };
  const maxScanRows = Math.floor(height * 0.14);

  const isRowDarkAcrossFrames = (y: number) => {
    let darkFrames = 0;
    for (const f of frames) {
      let darkPx = 0;
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 3;
        const luma = 0.299 * f[p] + 0.587 * f[p + 1] + 0.114 * f[p + 2];
        if (luma < 16) darkPx++;
      }
      if (darkPx / width >= 0.88) darkFrames++;
    }
    return darkFrames / frames.length >= 0.8;
  };

  let topRows = 0;
  for (let y = 0; y < maxScanRows; y++) {
    if (isRowDarkAcrossFrames(y)) topRows++;
    else break;
  }

  let bottomRows = 0;
  for (let y = height - 1; y >= height - maxScanRows; y--) {
    if (isRowDarkAcrossFrames(y)) bottomRows++;
    else break;
  }

  return {
    top: round3(topRows / height),
    bottom: round3(bottomRows / height),
  };
}

export function detectWebcamOverlay(
  frames: Uint8Array[],
  width: number,
  height: number
): WebcamDetectionResult {
  const fallbackRect: NormalizedRect = { x: 0.01, y: 0.05, width: 0.25, height: 0.28 };
  const nFrames = frames.length;
  if (nFrames < 2) {
    return {
      found: false,
      confidence: 0,
      side: "left",
      rect: fallbackRect,
      reason: "Insufficient frames sampled to detect picture-in-picture webcam.",
    };
  }

  const pxCount = width * height;
  const mean = new Float32Array(pxCount * 3);
  for (let f = 0; f < nFrames; f++) {
    const fr = frames[f];
    for (let i = 0; i < pxCount * 3; i++) {
      mean[i] += fr[i] / nFrames;
    }
  }

  const mad = new Float32Array(pxCount);
  const adjMotion = new Float32Array(pxCount);
  for (let f = 0; f < nFrames; f++) {
    const fr = frames[f];
    const prev = f > 0 ? frames[f - 1] : null;
    for (let i = 0; i < pxCount; i++) {
      const p = i * 3;
      mad[i] +=
        (Math.abs(fr[p] - mean[p]) +
          Math.abs(fr[p + 1] - mean[p + 1]) +
          Math.abs(fr[p + 2] - mean[p + 2])) /
        (3 * nFrames);
      if (prev) {
        adjMotion[i] +=
          (Math.abs(fr[p] - prev[p]) +
            Math.abs(fr[p + 1] - prev[p + 1]) +
            Math.abs(fr[p + 2] - prev[p + 2])) /
          (3 * (nFrames - 1));
      }
    }
  }

  let totalMad = 0;
  for (let i = 0; i < pxCount; i++) totalMad += mad[i];
  const avgFrameMad = totalMad / pxCount;

  // Gradients of the mean image: persistent PiP borders remain sharp, moving gameplay blurs out
  const mh = new Float32Array(pxCount);
  const mv = new Float32Array(pxCount);
  for (let y = 1; y < height; y++) {
    for (let x = 1; x < width; x++) {
      const i = y * width + x;
      const p = i * 3;
      const pu = ((y - 1) * width + x) * 3;
      const pl = (y * width + (x - 1)) * 3;
      mh[i] =
        (Math.abs(mean[p] - mean[pu]) +
          Math.abs(mean[p + 1] - mean[pu + 1]) +
          Math.abs(mean[p + 2] - mean[pu + 2])) /
        3;
      mv[i] =
        (Math.abs(mean[p] - mean[pl]) +
          Math.abs(mean[p + 1] - mean[pl + 1]) +
          Math.abs(mean[p + 2] - mean[pl + 2])) /
        3;
    }
  }

  const rowEdge = (x1: number, x2: number, y: number): number => {
    const safeY = clamp(y, 1, height - 2);
    let sum = 0;
    const len = Math.max(1, x2 - x1);
    for (let x = x1; x < x2; x++) {
      const e = Math.max(
        mh[safeY * width + x],
        mh[(safeY - 1) * width + x],
        mh[(safeY + 1) * width + x]
      );
      sum += e;
    }
    return sum / len;
  };

  const colEdge = (x: number, y1: number, y2: number): number => {
    const safeX = clamp(x, 1, width - 2);
    let sum = 0;
    const len = Math.max(1, y2 - y1);
    for (let y = y1; y < y2; y++) {
      const e = Math.max(
        mv[y * width + safeX],
        mv[y * width + safeX - 1],
        mv[y * width + safeX + 1]
      );
      sum += e;
    }
    return sum / len;
  };

  interface Candidate {
    score: number;
    side: "left" | "right";
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    borderStrength: number;
    inMad: number;
    inMot: number;
    inSkin: number;
    inStd: number;
  }

  let best: Candidate | null = null;
  const sides: Array<"left" | "right"> = ["left", "right"];

  for (const side of sides) {
    for (let rw = 20; rw <= 58; rw += 2) {
      for (let rh = 14; rh <= 40; rh += 2) {
        // Real 16:9 aspect scaling check (reject tall narrow chat columns & thin banners)
        const boxAspect = (rw / width * 16) / (rh / height * 9);
        if (boxAspect < 0.85 || boxAspect > 2.3) continue;

        for (const margin of [0, 2, 4, 8]) {
          const x1 = side === "left" ? margin : width - margin - rw;
          const x2 = x1 + rw;
          if (x1 < 0 || x2 > width) continue;

          for (let y1 = 2; y1 <= height - rh - 2; y1 += 2) {
            const y2 = y1 + rh;
            const topE = rowEdge(x1 + 1, x2 - 1, y1);
            const botE = rowEdge(x1 + 1, x2 - 1, y2);
            const innerX = side === "left" ? x2 : x1;
            const innerSideE = colEdge(innerX, y1 + 1, y2 - 1);
            const outerSideE =
              margin > 0 ? colEdge(side === "left" ? x1 : x2, y1 + 1, y2 - 1) : innerSideE;

            const minCornerEdge = Math.min(topE, botE, innerSideE);
            const borderStrength =
              minCornerEdge * 0.5 + (topE + botE + innerSideE + outerSideE) * 0.125;
            if (borderStrength < 14 || minCornerEdge < 10) continue;

            let inMad = 0;
            let inMot = 0;
            let inSkin = 0;
            let inDark = 0;
            let sumLuma = 0;
            let sumLumaSq = 0;
            let cnt = 0;

            for (let y = y1 + 2; y < y2 - 2; y++) {
              for (let x = x1 + 2; x < x2 - 2; x++) {
                const idx = y * width + x;
                const p = idx * 3;
                inMad += mad[idx];
                inMot += adjMotion[idx];
                const r = mean[p];
                const g = mean[p + 1];
                const b = mean[p + 2];
                const luma = 0.299 * r + 0.587 * g + 0.114 * b;
                sumLuma += luma;
                sumLumaSq += luma * luma;
                if (luma < 18) inDark++;

                const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
                const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
                if (cb >= 75 && cb <= 130 && cr >= 130 && cr <= 178 && luma > 30) {
                  inSkin++;
                }
                cnt++;
              }
            }
            if (cnt === 0) continue;
            inMad /= cnt;
            inMot /= cnt;
            inSkin /= cnt;
            inDark /= cnt;
            const meanLuma = sumLuma / cnt;
            const inStd = Math.sqrt(Math.max(0, sumLumaSq / cnt - meanLuma * meanLuma));

            // Reject black bars, flat UI cards, and completely static HUD elements
            if (inDark > 0.7 || inStd < 12 || inMot < 1.8) continue;

            const stabilityRatio = avgFrameMad / Math.max(4, inMad);
            // Must show webcam contrast vs background OR clear human skin tones + steady PiP border
            if (stabilityRatio < 1.25 && inSkin < 0.14) continue;

            const stabilityBonus = clamp(stabilityRatio, 0.3, 1.75);
            const skinBonus = 0.7 + Math.min(0.85, inSkin * 4);
            const score = borderStrength * stabilityBonus * skinBonus;

            if (!best || score > best.score) {
              best = {
                score,
                side,
                x1,
                y1,
                x2,
                y2,
                borderStrength,
                inMad,
                inMot,
                inSkin,
                inStd,
              };
            }
          }
        }
      }
    }
  }

  if (!best) {
    return {
      found: false,
      confidence: 0.15,
      side: "left",
      rect: fallbackRect,
      reason: "No persistent side-positioned webcam PiP overlay detected across frames.",
    };
  }

  // Refine top/side borders slightly outward to nearest strong mean-frame edge ridge
  let ry1 = best.y1;
  const ry2 = best.y2;
  const rx1 = best.x1;
  const rx2 = best.x2;
  const baseTop = rowEdge(rx1 + 1, rx2 - 1, ry1);
  for (let dy = -4; dy <= -1; dy++) {
    const cy = ry1 + dy;
    if (cy >= 1 && rowEdge(rx1 + 1, rx2 - 1, cy) >= baseTop * 0.72) {
      ry1 = cy;
    }
  }

  const calibratedConf = clamp(Number(((best.score - 22) / 90).toFixed(2)), 0, 0.99);
  const found = calibratedConf >= 0.45 && best.score >= 55;

  const rect: NormalizedRect = {
    x: round3(rx1 / width),
    y: round3(ry1 / height),
    width: round3(clamp((rx2 - rx1) / width, 0.1, 0.45)),
    height: round3(clamp((ry2 - ry1) / height, 0.12, 0.5)),
  };

  return {
    found,
    confidence: calibratedConf,
    side: best.side,
    rect,
    reason: found
      ? `Detected persistent ${best.side}-side streamer webcam overlay (${Math.round(rect.width * 100)}%×${Math.round(rect.height * 100)}% at x=${Math.round(rect.x * 100)}%, y=${Math.round(rect.y * 100)}%, score=${best.score.toFixed(1)}).`
      : `Low PiP confidence (${best.score.toFixed(1)}); treating video as standard single-frame content.`,
  };
}

export function trackGameplayFocus(params: {
  frames: Uint8Array[];
  timestamps: number[];
  width: number;
  height: number;
  srcWidth: number;
  srcHeight: number;
  webcamRect: NormalizedRect;
  hasWebcam: boolean;
  aspectRatio?: AspectRatio;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  reframeMode?: ReframeMode;
  splitRatio?: number;
}): {
  gameplayRect: NormalizedRect;
  gameplayTrack: GameplayTrackPoint[];
  subjectTrack: SubjectTrackFrame[];
  trackingMetrics: TrackingMetrics;
} {
  const {
    frames,
    timestamps,
    width,
    height,
    srcWidth,
    srcHeight,
    webcamRect,
    hasWebcam,
  } = params;
  const splitRatio = params.splitRatio ?? 0.35;
  const dims = resolveAspectRatioDimensions(
    params.aspectRatio ?? "9:16",
    params.customDimensions
  );
  const targetHNorm = hasWebcam ? Math.max(0.2, 1 - splitRatio) : 1;
  const lowerAspect = dims.width / Math.max(1, dims.height * targetHNorm);

  const bars = detectLetterboxMargins(frames, width, height);
  const topY = bars.top;
  const botY = 1 - bars.bottom;
  const cropHNorm = round3(clamp(botY - topY, 0.5, 1));
  const cropWNorm = round3(
    clamp(cropHNorm * (srcHeight / srcWidth) * lowerAspect, 0.28, 0.85)
  );
  const cropWPx = clamp(Math.round(cropWNorm * width), 16, width);
  const maxX = Math.max(0, width - cropWPx);

  const camX1 = hasWebcam ? Math.floor(clamp(webcamRect.x - 0.01, 0, 1) * width) : -1;
  const camX2 = hasWebcam
    ? Math.ceil(clamp(webcamRect.x + webcamRect.width + 0.01, 0, 1) * width)
    : -1;
  const camY1 = hasWebcam ? Math.floor(clamp(webcamRect.y - 0.01, 0, 1) * height) : -1;
  const camY2 = hasWebcam
    ? Math.ceil(clamp(webcamRect.y + webcamRect.height + 0.01, 0, 1) * height)
    : -1;

  const yMin = Math.floor(topY * height);
  const yMax = Math.ceil(botY * height);
  const camArea = Math.max(1, (camX2 - camX1) * (camY2 - camY1));

  const { sceneCutIndices, sceneCutTimesSec, reactionPeakTimesSec } =
    detectSceneCutsAndPeaks({
      frames,
      timestamps,
      width,
      height,
      webcamRect,
      hasWebcam,
    });

  const rawXList: number[] = [];
  const rawSubjects: Array<{
    detected: boolean;
    confidence: number;
    subjectBox: NormalizedRect | null;
  }> = [];

  for (let f = 0; f < frames.length; f++) {
    const cur = frames[f];
    const isCut = sceneCutIndices.has(f);
    const neighbor =
      !isCut && f > 0
        ? frames[f - 1]
        : f + 1 < frames.length && !sceneCutIndices.has(f + 1)
          ? frames[f + 1]
          : null;

    let mr = 0;
    let mg = 0;
    let mb = 0;
    let playCnt = 0;
    for (let y = yMin; y < yMax; y++) {
      for (let x = 0; x < width; x++) {
        if (hasWebcam && x >= camX1 && x < camX2 && y >= camY1 && y < camY2) {
          continue;
        }
        const p = (y * width + x) * 3;
        mr += cur[p];
        mg += cur[p + 1];
        mb += cur[p + 2];
        playCnt++;
      }
    }
    if (playCnt > 0) {
      mr /= playCnt;
      mg /= playCnt;
      mb /= playCnt;
    }

    const salMap = new Float32Array(width * height);
    const colSaliency = new Float64Array(width);
    let salSum = 0;
    let maxPixSal = 0;

    for (let y = yMin; y < yMax; y++) {
      for (let x = 0; x < width; x++) {
        if (hasWebcam && x >= camX1 && x < camX2 && y >= camY1 && y < camY2) {
          continue;
        }
        const p = (y * width + x) * 3;
        const r = cur[p];
        const g = cur[p + 1];
        const b = cur[p + 2];
        const mot = neighbor
          ? (Math.abs(r - neighbor[p]) +
              Math.abs(g - neighbor[p + 1]) +
              Math.abs(b - neighbor[p + 2])) /
            3
          : 0;
        const dx =
          x + 1 < width
            ? (Math.abs(r - cur[p + 3]) +
                Math.abs(g - cur[p + 4]) +
                Math.abs(b - cur[p + 5])) /
              3
            : 0;
        const dy =
          y + 1 < height
            ? (Math.abs(r - cur[p + width * 3]) +
                Math.abs(g - cur[p + width * 3 + 1]) +
                Math.abs(b - cur[p + width * 3 + 2])) /
              3
            : 0;
        const distFg =
          (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb)) / 3;
        const chromaPop = Math.max(r, g, b) - Math.min(r, g, b);
        const val =
          mot * 0.45 + ((dx + dy) * 0.5) * 0.22 + distFg * 0.23 + chromaPop * 0.1;
        salMap[y * width + x] = val;
        colSaliency[x] += val;
        salSum += val;
        if (val > maxPixSal) maxPixSal = val;
      }
    }

    const meanPixSal = playCnt > 0 ? salSum / playCnt : 0;

    // Locate tight 2D primary subject bounding box inside a localized region around peak saliency
    const prefix = new Float64Array(width + 1);
    for (let x = 0; x < width; x++) {
      prefix[x + 1] = prefix[x] + colSaliency[x];
    }

    const totalSal = Math.max(1, prefix[width]);
    let bestSeedCx = Math.floor(maxX / 2);
    let bestSeedVal = -Infinity;
    for (let cx = 0; cx <= maxX; cx++) {
      const innerStart = cx + Math.floor(cropWPx * 0.2);
      const innerEnd = cx + Math.ceil(cropWPx * 0.8);
      const fullSal = (prefix[cx + cropWPx] - prefix[cx]) / totalSal;
      const innerSal = (prefix[innerEnd] - prefix[innerStart]) / totalSal;
      let winSal = fullSal * 0.72 + innerSal * 0.28;
      if (hasWebcam) {
        const ox = Math.max(0, Math.min(cx + cropWPx, camX2) - Math.max(cx, camX1));
        const oy = Math.max(0, Math.min(yMax, camY2) - Math.max(yMin, camY1));
        winSal -= ((ox * oy) / camArea) * 0.12;
      }
      if (winSal > bestSeedVal) {
        bestSeedVal = winSal;
        bestSeedCx = cx;
      }
    }

    // Refine 2D subject bounding box inside [bestSeedCx - 6 .. bestSeedCx + cropWPx + 6]
    const searchX1 = Math.max(0, bestSeedCx - 6);
    const searchX2 = Math.min(width, bestSeedCx + cropWPx + 6);
    let localPeakSal = 0;
    let peakX = Math.floor((searchX1 + searchX2) / 2);
    let peakY = Math.floor((yMin + yMax) / 2);

    for (let y = yMin; y < yMax; y++) {
      for (let x = searchX1; x < searchX2; x++) {
        const v = salMap[y * width + x];
        if (v > localPeakSal) {
          localPeakSal = v;
          peakX = x;
          peakY = y;
        }
      }
    }

    const peakContrast =
      meanPixSal > 0.2 ? localPeakSal / meanPixSal : localPeakSal > 8 ? 3 : 0;
    const confidence = clamp(
      Number(
        (
          clamp((localPeakSal - 6) / 36, 0, 0.65) +
          clamp((peakContrast - 1.25) / 5, 0, 0.35)
        ).toFixed(2)
      ),
      0,
      0.99
    );
    const detected = confidence >= 0.3 && localPeakSal >= 10;

    let subjectBox: NormalizedRect | null = null;
    if (detected) {
      const salThresh = Math.max(8, meanPixSal * 1.45, localPeakSal * 0.34);
      const boxWinW = Math.max(12, Math.floor(width * 0.32));
      const boxWinH = Math.max(12, Math.floor(height * 0.56));
      const bxStart = Math.max(0, peakX - Math.floor(boxWinW / 2));
      const bxEnd = Math.min(width, peakX + Math.ceil(boxWinW / 2));
      const byStart = Math.max(yMin, peakY - Math.floor(boxWinH / 2));
      const byEnd = Math.min(yMax, peakY + Math.ceil(boxWinH / 2));

      let minSx = width;
      let maxSx = 0;
      let minSy = height;
      let maxSy = 0;
      let fgHits = 0;

      for (let y = byStart; y < byEnd; y++) {
        for (let x = bxStart; x < bxEnd; x++) {
          if (salMap[y * width + x] >= salThresh) {
            if (x < minSx) minSx = x;
            if (x > maxSx) maxSx = x;
            if (y < minSy) minSy = y;
            if (y > maxSy) maxSy = y;
            fgHits++;
          }
        }
      }

      if (fgHits >= 4) {
        const rawW = clamp((maxSx - minSx + 2) / width, 0.06, 0.55);
        const rawH = clamp((maxSy - minSy + 2) / height, 0.12, 0.65);
        const rx = round3(clamp(minSx / width, 0, 1 - rawW));
        const ry = round3(clamp(minSy / height, 0, 1 - rawH));
        subjectBox = {
          x: rx,
          y: ry,
          width: round3(rawW),
          height: round3(rawH),
        };
      }
    }

    rawSubjects.push({ detected, confidence, subjectBox });

    // Choose horizontal crop cx ensuring subjectBox fits inside [cx, cx + cropW] cleanly
    let bestCx = bestSeedCx;
    if (subjectBox) {
      const subCenter = (subjectBox.x + subjectBox.width / 2) * width;
      let targetCx = clamp(Math.round(subCenter - cropWPx / 2), 0, maxX);
      const sbLeft = subjectBox.x * width;
      const sbRight = (subjectBox.x + subjectBox.width) * width;
      if (sbRight - sbLeft <= cropWPx - 4) {
        const minValidCx = Math.max(0, Math.ceil(sbRight - cropWPx + 2));
        const maxValidCx = Math.min(maxX, Math.floor(sbLeft - 2));
        if (minValidCx <= maxValidCx) {
          targetCx = clamp(targetCx, minValidCx, maxValidCx);
        }
      }
      bestCx = targetCx;
    }

    rawXList.push(bestCx / width);
  }

  // Smooth X trajectory across continuous shots ONLY, snapping immediately across scene cuts
  const smoothed = [...rawXList];
  if (smoothed.length >= 3) {
    for (let i = 1; i < smoothed.length - 1; i++) {
      if (sceneCutIndices.has(i) || sceneCutIndices.has(i + 1)) {
        continue;
      }
      smoothed[i] = 0.2 * rawXList[i - 1] + 0.6 * rawXList[i] + 0.2 * rawXList[i + 1];
    }
  }

  const maxNormX = round3(Math.max(0, 1 - cropWNorm));
  const gameplayTrack: GameplayTrackPoint[] = smoothed.map((val, idx) => ({
    tSec: timestamps[idx] ?? idx,
    x: round3(clamp(val, 0, maxNormX)),
  }));

  for (let i = 1; i < gameplayTrack.length; i++) {
    if (sceneCutIndices.has(i)) continue;
    const dt = Math.max(0.4, gameplayTrack[i].tSec - gameplayTrack[i - 1].tSec);
    const maxStep = 0.28 * dt;
    const delta = gameplayTrack[i].x - gameplayTrack[i - 1].x;
    if (Math.abs(delta) > maxStep) {
      gameplayTrack[i].x = round3(
        clamp(gameplayTrack[i - 1].x + Math.sign(delta) * maxStep, 0, maxNormX)
      );
    }
  }

  // Build full subject-tracking telemetry per evaluated frame
  const subjectTrack: SubjectTrackFrame[] = [];
  let detectedFrames = 0;
  let confSum = 0;
  let framesWith95PctCoverage = 0;
  let maxTrackingGapSec = 0;
  let lastDetectedTime = timestamps[0] ?? 0;

  for (let i = 0; i < frames.length; i++) {
    const tSec = round3(timestamps[i] ?? i);
    const sub = rawSubjects[i];
    const gx = gameplayTrack[i]?.x ?? 0;
    const cropBox: NormalizedRect = {
      x: gx,
      y: topY,
      width: cropWNorm,
      height: cropHNorm,
    };

    const areaPct =
      sub.detected && sub.subjectBox
        ? computeAreaInsideCropPct(sub.subjectBox, cropBox)
        : sub.detected
          ? 100
          : 0;

    if (sub.detected) {
      detectedFrames++;
      confSum += sub.confidence;
      if (areaPct >= 95) framesWith95PctCoverage++;
      if (i > 0) {
        const dt = tSec - lastDetectedTime;
        if (dt > maxTrackingGapSec) maxTrackingGapSec = dt;
      }
      lastDetectedTime = tSec;
    }

    subjectTrack.push({
      tSec,
      detected: sub.detected,
      confidence: sub.confidence,
      subjectBox: sub.subjectBox,
      cropBox,
      subjectAreaInsideCropPct: areaPct,
    });
  }

  const endT = timestamps[timestamps.length - 1] ?? 0;
  if (frames.length > 0 && endT - lastDetectedTime > maxTrackingGapSec) {
    maxTrackingGapSec = endT - lastDetectedTime;
  }

  const evaluatedFrames = frames.length;
  const trackingMetrics: TrackingMetrics = {
    evaluatedFrames,
    detectedFrames,
    recallPct:
      evaluatedFrames > 0
        ? Number(((detectedFrames / evaluatedFrames) * 100).toFixed(1))
        : 0,
    avgConfidence:
      detectedFrames > 0
        ? Number((confSum / detectedFrames).toFixed(2))
        : 0,
    framesWith95PctCoverage,
    coverage95PctRate:
      detectedFrames > 0
        ? Number(((framesWith95PctCoverage / detectedFrames) * 100).toFixed(1))
        : 0,
    maxTrackingGapSec: Number(maxTrackingGapSec.toFixed(2)),
    sceneCutTimesSec,
    reactionPeakTimesSec,
    detectorType: "saliency-motion-color-heuristic",
  };

  const sortedX = [...gameplayTrack].map((p) => p.x).sort((a, b) => a - b);
  const medianX =
    sortedX.length > 0 ? sortedX[Math.floor(sortedX.length / 2)] : round3(maxNormX / 2);

  return {
    gameplayRect: {
      x: medianX,
      y: topY,
      width: cropWNorm,
      height: cropHNorm,
    },
    gameplayTrack,
    subjectTrack,
    trackingMetrics,
  };
}

export async function detectWebcamForVideo(params: {
  videoPath: string;
  srcWidth: number;
  srcHeight: number;
  totalDurationSec: number;
  anchorSec?: number;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<WebcamDetectionResult> {
  const defaultRect: NormalizedRect = { x: 0.01, y: 0.36, width: 0.24, height: 0.26 };
  if (params.srcWidth / Math.max(1, params.srcHeight) < 1.35) {
    return {
      found: false,
      confidence: 0,
      side: "left",
      rect: defaultRect,
      reason: `Source (${params.srcWidth}×${params.srcHeight}) is not landscape widescreen; standard crop recommended.`,
    };
  }
  const anchor = Math.max(0, params.anchorSec ?? 0);
  const contextStart = Math.max(0, anchor);
  const contextDur = Math.min(
    180,
    Math.max(8, params.totalDurationSec - contextStart)
  );
  const sample = await sampleRgbFrames({
    videoPath: params.videoPath,
    startSec: contextStart,
    durationSec: contextDur,
    frameCount: 14,
    signal: params.signal,
    jobId: params.jobId,
  });
  return detectWebcamOverlay(sample.frames, sample.width, sample.height);
}

export async function detectStreamLayoutForClip(params: {
  videoPath: string;
  srcWidth: number;
  srcHeight: number;
  totalDurationSec: number;
  startSec?: number;
  endSec?: number;
  aspectRatio?: AspectRatio;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  reframeMode?: ReframeMode;
  forceDetect?: boolean;
  precomputedWebcam?: WebcamDetectionResult | null;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<StreamLayoutDetectionResult> {
  const startSec = Math.max(0, params.startSec ?? 0);
  const clipDur = Math.max(
    4,
    (params.endSec && params.endSec > startSec
      ? params.endSec - startSec
      : Math.min(35, params.totalDurationSec - startSec))
  );
  const srcAspect = params.srcWidth / Math.max(1, params.srcHeight);

  const defaultCam: NormalizedRect = { x: 0.01, y: 0.36, width: 0.24, height: 0.26 };
  const defaultGame: NormalizedRect = { x: 0.25, y: 0, width: 0.5, height: 1 };
  const emptyMetrics: TrackingMetrics = {
    evaluatedFrames: 0,
    detectedFrames: 0,
    recallPct: 0,
    avgConfidence: 0,
    framesWith95PctCoverage: 0,
    coverage95PctRate: 0,
    maxTrackingGapSec: 0,
    sceneCutTimesSec: [],
    reactionPeakTimesSec: [],
    detectorType: "saliency-motion-color-heuristic",
  };

  if (srcAspect < 1.35 && !params.forceDetect) {
    return {
      isStreamingLayout: false,
      contentType: "standard",
      confidence: 0,
      webcamSide: "left",
      webcamRect: defaultCam,
      gameplayRect: defaultGame,
      splitRatio: 0.35,
      gameplayTrack: [],
      subjectTrack: [],
      trackingMetrics: emptyMetrics,
      suggestedBeatTimestampsSec: [],
      reason: `Source (${params.srcWidth}×${params.srcHeight}) is not landscape widescreen; standard crop recommended.`,
      suggestedStreamLayout: null,
    };
  }

  let webcam: WebcamDetectionResult;
  if (params.precomputedWebcam) {
    webcam = params.precomputedWebcam;
  } else {
    const contextStart = Math.max(0, startSec - 30);
    const contextDur = Math.min(
      Math.max(clipDur, 24),
      180,
      Math.max(2, params.totalDurationSec - contextStart)
    );
    const contextSample = await sampleRgbFrames({
      videoPath: params.videoPath,
      startSec: contextStart,
      durationSec: contextDur,
      frameCount: 14,
      signal: params.signal,
      jobId: params.jobId,
    });
    webcam = detectWebcamOverlay(
      contextSample.frames,
      contextSample.width,
      contextSample.height
    );
  }

  // Sample >= 30 frames per clip (max step <= ~0.75s so no tracking gap > 1s when visible)
  const targetSampleCount = clamp(Math.max(30, Math.ceil(clipDur / 0.75)), 30, 64);
  const clipSample = await sampleRgbFrames({
    videoPath: params.videoPath,
    startSec,
    durationSec: Math.min(clipDur, Math.max(2, params.totalDurationSec - startSec)),
    frameCount: targetSampleCount,
    signal: params.signal,
    jobId: params.jobId,
  });

  const activeWebcam = webcam.found ? webcam.rect : defaultCam;
  const hasWebcam = webcam.found;
  const effectiveSplitRatio =
    params.reframeMode === "face_priority" && hasWebcam ? 0.42 : 0.35;
  const tracked =
    clipSample.frames.length >= 2
      ? trackGameplayFocus({
          frames: clipSample.frames,
          timestamps: clipSample.timestamps,
          width: clipSample.width,
          height: clipSample.height,
          srcWidth: params.srcWidth,
          srcHeight: params.srcHeight,
          webcamRect: activeWebcam,
          hasWebcam,
          aspectRatio: params.aspectRatio ?? "9:16",
          customDimensions: params.customDimensions,
          reframeMode: params.reframeMode,
          splitRatio: effectiveSplitRatio,
        })
      : {
          gameplayRect: defaultGame,
          gameplayTrack: [],
          subjectTrack: [],
          trackingMetrics: emptyMetrics,
        };

  if (params.reframeMode === "center_subject" && tracked.gameplayTrack.length > 0) {
    const centeredX = Number(
      Math.max(0, Math.min(1 - tracked.gameplayRect.width, (1 - tracked.gameplayRect.width) / 2)).toFixed(3)
    );
    tracked.gameplayRect = { ...tracked.gameplayRect, x: centeredX };
  }

  const suggestedBeatTimestampsSec = Array.from(
    new Set([
      ...tracked.trackingMetrics.reactionPeakTimesSec,
      ...tracked.trackingMetrics.sceneCutTimesSec,
    ])
  )
    .sort((a, b) => a - b)
    .slice(0, 12);

  const isStreamingLayout = webcam.found;
  const suggestedStreamLayout: StreamLayoutConfig | null =
    isStreamingLayout || params.forceDetect
      ? {
          webcamRect: activeWebcam,
          gameplayRect: tracked.gameplayRect,
          splitRatio: effectiveSplitRatio,
          autoTrackGameplay:
            params.reframeMode !== "center_subject" &&
            tracked.gameplayTrack.length >= 2,
          gameplayTrack: tracked.gameplayTrack,
          subjectTrack: tracked.subjectTrack,
          trackingMetrics: tracked.trackingMetrics,
          webcamSide: webcam.found ? webcam.side : "custom",
          detectionConfidence: webcam.confidence,
          detectionReason: webcam.reason,
        }
      : null;

  return {
    isStreamingLayout,
    contentType: isStreamingLayout ? "streaming_gameplay" : "standard",
    confidence: webcam.confidence,
    webcamSide: webcam.side,
    webcamRect: activeWebcam,
    gameplayRect: tracked.gameplayRect,
    splitRatio: effectiveSplitRatio,
    gameplayTrack: tracked.gameplayTrack,
    subjectTrack: tracked.subjectTrack,
    trackingMetrics: tracked.trackingMetrics,
    suggestedBeatTimestampsSec,
    reason: webcam.reason,
    suggestedStreamLayout,
  };
}
