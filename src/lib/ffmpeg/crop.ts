import type { CropMode } from "@prisma/client";
import type {
  AspectRatio,
  CameraMotionPreset,
  ColorGradePreset,
  GameplayTrackPoint,
  LayoutMode,
  StreamLayoutConfig,
  SubjectEmphasisMode,
  TransitionStyle,
} from "@/lib/validation/clip";

export interface CustomCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ASPECT_RATIO_DIMENSIONS: Record<
  AspectRatio,
  { width: number; height: number; ratio: number }
> = {
  "9:16": { width: 1080, height: 1920, ratio: 9 / 16 },
  "1:1": { width: 1080, height: 1080, ratio: 1 },
  "4:5": { width: 1080, height: 1350, ratio: 4 / 5 },
  "3:4": { width: 1080, height: 1440, ratio: 3 / 4 },
  "16:9": { width: 1920, height: 1080, ratio: 16 / 9 },
  custom: { width: 1080, height: 1920, ratio: 9 / 16 },
};

export interface CropCalculationInput {
  srcWidth: number;
  srcHeight: number;
  cropMode: CropMode;
  aspectRatio?: AspectRatio;
  customCrop?: CustomCropRect | null;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  cropZoom?: number;
  cropPanX?: number;
  cropPanY?: number;
}

export interface CropCalculationResult {
  cropW: number;
  cropH: number;
  cropX: number;
  cropY: number;
  targetWidth: number;
  targetHeight: number;
  filterString: string;
}

function makeEven(n: number): number {
  const rounded = Math.max(2, Math.floor(n));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

export function resolveAspectRatioDimensions(
  aspectRatio?: string,
  customDimensions?: { width?: number | null; height?: number | null } | null
): {
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  ratio: number;
} {
  if (aspectRatio === "custom" && customDimensions?.width && customDimensions?.height) {
    const w = makeEven(Math.max(360, Math.min(1920, customDimensions.width)));
    const h = makeEven(Math.max(360, Math.min(1920, customDimensions.height)));
    return {
      aspectRatio: "custom",
      width: w,
      height: h,
      ratio: w / h,
    };
  }
  if (
    aspectRatio === "9:16" ||
    aspectRatio === "1:1" ||
    aspectRatio === "4:5" ||
    aspectRatio === "3:4" ||
    aspectRatio === "16:9" ||
    aspectRatio === "custom"
  ) {
    return {
      aspectRatio,
      ...ASPECT_RATIO_DIMENSIONS[aspectRatio],
    };
  }
  return {
    aspectRatio: "9:16",
    ...ASPECT_RATIO_DIMENSIONS["9:16"],
  };
}

export function computeCropRect(
  input: CropCalculationInput
): CropCalculationResult {
  const { srcWidth, srcHeight, cropMode, customCrop } = input;
  const dims = resolveAspectRatioDimensions(
    input.aspectRatio,
    input.customDimensions
  );

  if (srcWidth < 16 || srcHeight < 16) {
    throw new Error(
      `Source dimensions too small for ${dims.aspectRatio} crop: ${srcWidth}x${srcHeight}`
    );
  }

  const targetAspect = dims.ratio;
  const srcAspect = srcWidth / srcHeight;

  let cropW: number;
  let cropH: number;
  let cropX: number;
  let cropY: number;

  if (cropMode === "CUSTOM" && customCrop) {
    const clampedX = Math.max(0, Math.min(0.95, customCrop.x));
    const clampedY = Math.max(0, Math.min(0.95, customCrop.y));
    const clampedW = Math.max(0.05, Math.min(1 - clampedX, customCrop.width));
    const clampedH = Math.max(0.05, Math.min(1 - clampedY, customCrop.height));

    cropW = makeEven(Math.min(srcWidth, Math.round(clampedW * srcWidth)));
    cropH = makeEven(Math.min(srcHeight, Math.round(clampedH * srcHeight)));
    cropX = Math.max(
      0,
      Math.min(srcWidth - cropW, Math.round(clampedX * srcWidth))
    );
    cropY = Math.max(
      0,
      Math.min(srcHeight - cropH, Math.round(clampedY * srcHeight))
    );
  } else if (srcAspect >= targetAspect) {
    // Source is wider than target aspect ratio
    cropH = makeEven(srcHeight);
    cropW = makeEven(Math.min(srcWidth, Math.round(cropH * targetAspect)));
    cropY = Math.max(0, Math.floor((srcHeight - cropH) / 2));

    if (cropMode === "LEFT") {
      cropX = 0;
    } else if (cropMode === "RIGHT") {
      cropX = Math.max(0, srcWidth - cropW);
    } else {
      cropX = Math.max(0, Math.floor((srcWidth - cropW) / 2));
    }
  } else {
    // Source is narrower/taller than target aspect ratio
    cropW = makeEven(srcWidth);
    cropH = makeEven(Math.min(srcHeight, Math.round(cropW / targetAspect)));
    cropX = Math.max(0, Math.floor((srcWidth - cropW) / 2));
    cropY = Math.max(0, Math.floor((srcHeight - cropH) / 2));
  }

  // Apply post-crop interactive zoom and pan when user adjusted them
  const zoom = Math.max(1, Math.min(3, input.cropZoom ?? 1));
  const panX = Math.max(-0.5, Math.min(0.5, input.cropPanX ?? 0));
  const panY = Math.max(-0.5, Math.min(0.5, input.cropPanY ?? 0));
  if (zoom > 1.005 || Math.abs(panX) > 0.005 || Math.abs(panY) > 0.005) {
    const zW = makeEven(Math.max(16, Math.round(cropW / zoom)));
    const zH = makeEven(Math.max(16, Math.round(cropH / zoom)));
    const baseCx = cropX + Math.floor((cropW - zW) / 2);
    const baseCy = cropY + Math.floor((cropH - zH) / 2);
    cropW = zW;
    cropH = zH;
    cropX = Math.max(0, Math.min(srcWidth - cropW, Math.round(baseCx + panX * cropW)));
    cropY = Math.max(0, Math.min(srcHeight - cropH, Math.round(baseCy + panY * cropH)));
  }

  const filterString = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dims.width}:${dims.height},setsar=1`;

  return {
    cropW,
    cropH,
    cropX,
    cropY,
    targetWidth: dims.width,
    targetHeight: dims.height,
    filterString,
  };
}

export interface VisualEffectsChainParams {
  subjectEmphasis?: SubjectEmphasisMode;
  impactFlashEnabled?: boolean;
  beatTimestampsSec?: number[];
  durationSec?: number;
  colorGradePreset?: ColorGradePreset;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  vignetteStrength?: number;
  filmGrainStrength?: number;
  motionBlurEnabled?: boolean;
  transitionStyle?: TransitionStyle;
}

export interface StreamSplitFilterInput extends VisualEffectsChainParams {
  srcWidth: number;
  srcHeight: number;
  aspectRatio?: AspectRatio;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  streamLayout: StreamLayoutConfig;
  assFilename?: string | null;
  transitionIn?: "none" | "fade";
  transitionOut?: "none" | "fade";
  fadeDur?: number;
  punchZoomEnabled?: boolean;
  punchZoomIntensity?: number;
  cameraMotion?: CameraMotionPreset;
  playbackSpeed?: number;
  cropZoom?: number;
  cropPanX?: number;
  cropPanY?: number;
  seamAccentColor?: string;
  outputFps?: 30 | 60;
}

export interface StreamSplitFilterResult {
  filterComplex: string;
  videoMapLabel: string;
  targetWidth: number;
  targetHeight: number;
  topHeight: number;
  bottomHeight: number;
  webcamCrop: { x: number; y: number; w: number; h: number };
  gameplayCrop: { x: number; y: number; w: number; h: number };
}

function selectSpacedBeats(
  beatsSec: number[] | undefined,
  durationSec: number,
  minGapSec: number,
  maxCount: number
): number[] {
  const safeDur = Math.max(2, durationSec);
  const raw = [...(beatsSec ?? [])]
    .filter((t) => Number.isFinite(t) && t >= 0.4 && t <= safeDur - 0.65)
    .sort((a, b) => a - b);

  const picked: number[] = [];
  for (const t of raw) {
    if (picked.length === 0 || t - picked[picked.length - 1] >= minGapSec) {
      picked.push(Number(t.toFixed(2)));
      if (picked.length >= maxCount) break;
    }
  }

  if (picked.length === 0 && safeDur >= 3) {
    picked.push(Number(Math.min(1.6, safeDur * 0.25).toFixed(2)));
    if (safeDur >= 7) {
      picked.push(Number((safeDur * 0.6).toFixed(2)));
    }
  }

  return picked;
}

export function buildSmoothPunchZoomFilter(
  beatsSec: number[] | undefined,
  intensity: number,
  outW: number,
  outH: number,
  fps: number,
  durationSec = 30
): string {
  const delta = Math.max(0.03, Math.min(0.22, intensity - 1));
  const beats = selectSpacedBeats(beatsSec, durationSec, 2.0, 6);
  if (beats.length === 0) return "";

  const terms = beats.map((b) => {
    const start = b.toFixed(2);
    const end = (b + 0.85).toFixed(2);
    return `if(between(it,${start},${end}),min(1,(it-${start})/0.18)*min(1,(${end}-it)/0.22),0)`;
  });

  return `fps=${fps},zoompan=z='1+${delta.toFixed(3)}*(${terms.join("+")})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=${fps},setsar=1`;
}

export function buildCameraMotionFilter(params: {
  cameraMotion?: CameraMotionPreset;
  punchZoomEnabled?: boolean;
  punchZoomIntensity?: number;
  beatTimestampsSec?: number[];
  outW: number;
  outH: number;
  fps: number;
  durationSec?: number;
}): string {
  const mode = params.cameraMotion ?? "none";
  if (mode === "punch_zoom" || (mode === "none" && params.punchZoomEnabled)) {
    return buildSmoothPunchZoomFilter(
      params.beatTimestampsSec,
      params.punchZoomIntensity ?? 1.1,
      params.outW,
      params.outH,
      params.fps,
      params.durationSec ?? 30
    );
  }
  switch (mode) {
    case "smooth_zoom_in":
      return `fps=${params.fps},zoompan=z='min(1.16,1+0.0012*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${params.outW}x${params.outH}:fps=${params.fps},setsar=1`;
    case "zoom_out":
      return `fps=${params.fps},zoompan=z='max(1,1.14-0.0011*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${params.outW}x${params.outH}:fps=${params.fps},setsar=1`;
    case "subtle_drift":
      return `fps=${params.fps},zoompan=z='1.06':x='(iw-iw/zoom)/2+(iw-iw/zoom)*0.36*sin(it*0.85)':y='ih/2-(ih/zoom/2)':d=1:s=${params.outW}x${params.outH}:fps=${params.fps},setsar=1`;
    case "shake":
      return `fps=${params.fps},zoompan=z='1.05':x='(iw-iw/zoom)/2+(iw-iw/zoom)*0.30*sin(it*18)':y='(ih-ih/zoom)/2+(ih-ih/zoom)*0.22*cos(it*23)':d=1:s=${params.outW}x${params.outH}:fps=${params.fps},setsar=1`;
    default:
      return "";
  }
}

export function buildVisualEffectsChain(params: VisualEffectsChainParams): string[] {
  const filters: string[] = [];
  if (params.subjectEmphasis === "vignette_pop") {
    filters.push("vignette=PI/6", "eq=contrast=1.08:saturation=1.12:brightness=0.01");
  } else if (params.subjectEmphasis === "crisp_contrast") {
    filters.push("unsharp=5:5:0.7:5:5:0.0", "eq=contrast=1.10:saturation=1.15");
  }

  switch (params.colorGradePreset ?? "none") {
    case "cinematic":
      filters.push("eq=contrast=1.10:saturation=0.90", "colorbalance=rs=0.04:gs=0.01:bs=-0.04");
      break;
    case "vibrant_gaming":
      filters.push("eq=contrast=1.12:saturation=1.28", "unsharp=5:5:0.45:5:5:0");
      break;
    case "warm_vlog":
      filters.push("eq=brightness=0.02:saturation=1.12", "colorbalance=rs=0.06:gs=0.02:bs=-0.05");
      break;
    case "mono_contrast":
      filters.push("hue=s=0", "eq=contrast=1.22");
      break;
    default:
      break;
  }

  const b = Math.max(-0.3, Math.min(0.3, params.brightness ?? 0));
  const c = Math.max(0.7, Math.min(1.5, params.contrast ?? 1));
  const s = Math.max(0, Math.min(2, params.saturation ?? 1));
  if (Math.abs(b) > 0.005 || Math.abs(c - 1) > 0.005 || Math.abs(s - 1) > 0.005) {
    filters.push(`eq=brightness=${b.toFixed(3)}:contrast=${c.toFixed(3)}:saturation=${s.toFixed(3)}`);
  }

  const vig = Math.max(0, Math.min(1, params.vignetteStrength ?? 0));
  if (vig > 0.02 && params.subjectEmphasis !== "vignette_pop") {
    const angle = (Math.PI / 6) * (0.4 + vig * 0.9);
    filters.push(`vignette=angle=${angle.toFixed(3)}`);
  }

  const grain = Math.max(0, Math.min(1, params.filmGrainStrength ?? 0));
  if (grain > 0.02) {
    const strength = Math.max(2, Math.min(18, Math.round(grain * 16)));
    filters.push(`noise=alls=${strength}:allf=t+u`);
  }

  if (params.motionBlurEnabled) {
    filters.push("tmix=frames=2:weights='1 1'");
  }

  if (params.impactFlashEnabled) {
    const beats = selectSpacedBeats(
      params.beatTimestampsSec,
      params.durationSec ?? 30,
      1.6,
      6
    );
    if (beats.length > 0) {
      const expr = beats
        .map((bt) => `between(t,${bt.toFixed(2)},${(bt + 0.12).toFixed(2)})`)
        .join("+");
      filters.push(`eq=brightness=0.11:enable='${expr}'`);
    }
  }
  return filters;
}

export function appendTransitionAndSpeedFilters(
  postFilters: string[],
  input: {
    transitionIn?: "none" | "fade";
    transitionOut?: "none" | "fade";
    transitionStyle?: TransitionStyle;
    fadeDur?: number;
    durationSec?: number;
    playbackSpeed?: number;
  }
) {
  const speed = Math.max(0.5, Math.min(2, input.playbackSpeed ?? 1));
  if (Math.abs(speed - 1) > 0.005) {
    postFilters.push(`setpts=${(1 / speed).toFixed(4)}*PTS`);
  }

  const dur = (input.durationSec ?? 0) / speed;
  const fade = input.fadeDur ?? 0.25;
  const tStyle = input.transitionStyle ?? "cut";

  if ((input.transitionIn === "fade" || tStyle === "fade") && dur > 0.5) {
    postFilters.push(`fade=t=in:st=0:d=${fade.toFixed(2)}`);
  } else if (tStyle === "flash" && dur > 0.4) {
    postFilters.push("eq=brightness=0.35:enable='between(t,0,0.16)'");
  } else if (tStyle === "wipe" && dur > 0.5) {
    postFilters.push(`fade=t=in:st=0:d=${Math.max(0.18, fade * 0.8).toFixed(2)}`);
  } else if (tStyle === "zoom_in" && dur > 0.5) {
    postFilters.push(`fade=t=in:st=0:d=${Math.max(0.12, fade * 0.6).toFixed(2)}`);
  }

  if ((input.transitionOut === "fade" || tStyle === "fade") && dur > fade + 0.1) {
    const outStart = Math.max(0, dur - fade);
    postFilters.push(`fade=t=out:st=${outStart.toFixed(2)}:d=${fade.toFixed(2)}`);
  }
}

export function buildGameplayXExpression(
  track: GameplayTrackPoint[],
  srcWidth: number,
  cropW: number,
  fallbackX: number
): string {
  const maxPx = Math.max(0, srcWidth - cropW);
  const clampPx = (v: number) => Math.max(0, Math.min(maxPx, Math.round(v)));

  const sorted = [...track]
    .filter((pt) => Number.isFinite(pt.tSec) && Number.isFinite(pt.x) && pt.tSec >= 0)
    .sort((a, b) => a.tSec - b.tSec);

  // Deduplicate timestamps within 0.1s
  const pts: Array<{ t: number; px: number }> = [];
  for (const pt of sorted) {
    const px = clampPx(pt.x * srcWidth);
    const t = Number(pt.tSec.toFixed(3));
    if (pts.length === 0 || t - pts[pts.length - 1].t >= 0.1) {
      pts.push({ t, px });
    }
  }

  if (pts.length < 2) {
    return String(pts.length === 1 ? pts[0].px : clampPx(fallbackX));
  }

  const allEqual = pts.every((p) => p.px === pts[0].px);
  if (allEqual) {
    return String(pts[0].px);
  }

  // Build nested FFmpeg piecewise linear expression: if(lt(t,t1), x0+slope*(t-t0), ...)
  let expr = String(pts[pts.length - 1].px);
  for (let i = pts.length - 2; i >= 0; i--) {
    const a = pts[i];
    const b = pts[i + 1];
    const dt = Math.max(0.05, Number((b.t - a.t).toFixed(3)));
    const dx = b.px - a.px;
    const segExpr =
      dx === 0
        ? String(a.px)
        : `clip(${a.px}+((t-${a.t.toFixed(3)})/${dt.toFixed(3)})*(${dx}),0,${maxPx})`;
    if (i === pts.length - 2) {
      expr = `if(lt(t,${b.t.toFixed(3)}),${segExpr},${b.px})`;
    } else {
      expr = `if(lt(t,${b.t.toFixed(3)}),${segExpr},${expr})`;
    }
  }

  return expr;
}

function appendPostRenderFilters(
  filters: string[],
  input: VisualEffectsChainParams & {
    assFilename?: string | null;
    transitionIn?: "none" | "fade";
    transitionOut?: "none" | "fade";
    fadeDur?: number;
    playbackSpeed?: number;
  }
) {
  filters.push(
    ...buildVisualEffectsChain({
      subjectEmphasis: input.subjectEmphasis,
      impactFlashEnabled: input.impactFlashEnabled,
      beatTimestampsSec: input.beatTimestampsSec,
      durationSec: input.durationSec,
      colorGradePreset: input.colorGradePreset,
      brightness: input.brightness,
      contrast: input.contrast,
      saturation: input.saturation,
      vignetteStrength: input.vignetteStrength,
      filmGrainStrength: input.filmGrainStrength,
      motionBlurEnabled: input.motionBlurEnabled,
    })
  );
  // Apply speed stretch and transitions before ASS so ASS timestamps match stretched video
  appendTransitionAndSpeedFilters(filters, input);
  if (input.assFilename) {
    filters.push(`ass=${input.assFilename}`);
  }
}

export function buildStreamSplitFilterComplex(
  input: StreamSplitFilterInput
): StreamSplitFilterResult {
  const { srcWidth, srcHeight, streamLayout } = input;
  const dims = resolveAspectRatioDimensions(
    input.aspectRatio,
    input.customDimensions
  );
  const fps = input.outputFps ?? 30;
  const durationSec = input.durationSec ?? 30;

  if (srcWidth < 16 || srcHeight < 16) {
    throw new Error(
      `Source dimensions too small for ${dims.aspectRatio} split layout: ${srcWidth}x${srcHeight}`
    );
  }

  const splitRatio = Math.max(0.22, Math.min(0.5, streamLayout.splitRatio ?? 0.35));
  const topHeight = makeEven(Math.round(dims.height * splitRatio));
  const bottomHeight = dims.height - topHeight;

  // Webcam crop rectangle (even dims clamped inside source)
  const camRect = streamLayout.webcamRect;
  const camX = Math.max(0, Math.min(srcWidth - 16, Math.round(camRect.x * srcWidth)));
  const camY = Math.max(0, Math.min(srcHeight - 16, Math.round(camRect.y * srcHeight)));
  const camW = makeEven(Math.min(srcWidth - camX, Math.max(16, Math.round(camRect.width * srcWidth))));
  const camH = makeEven(Math.min(srcHeight - camY, Math.max(16, Math.round(camRect.height * srcHeight))));

  // Gameplay crop rectangle (even dims clamped inside source + user zoom/pan)
  const gameRect = streamLayout.gameplayRect;
  const zoom = Math.max(1, Math.min(3, input.cropZoom ?? 1));
  const panX = Math.max(-0.5, Math.min(0.5, input.cropPanX ?? 0));
  const panY = Math.max(-0.5, Math.min(0.5, input.cropPanY ?? 0));
  const baseGH = Math.min(srcHeight, Math.max(16, Math.round(gameRect.height * srcHeight)));
  const baseGW = Math.min(srcWidth, Math.max(16, Math.round(gameRect.width * srcWidth)));
  const gH = makeEven(Math.max(16, Math.round(baseGH / zoom)));
  const gW = makeEven(Math.max(16, Math.round(baseGW / zoom)));
  const gY = Math.max(
    0,
    Math.min(
      srcHeight - gH,
      Math.round(gameRect.y * srcHeight + ((baseGH - gH) / 2) + panY * gH)
    )
  );
  const staticGX = Math.max(
    0,
    Math.min(
      srcWidth - gW,
      Math.round(gameRect.x * srcWidth + ((baseGW - gW) / 2) + panX * gW)
    )
  );

  const xExpr =
    streamLayout.autoTrackGameplay &&
    streamLayout.gameplayTrack &&
    streamLayout.gameplayTrack.length >= 2 &&
    zoom <= 1.005 &&
    Math.abs(panX) <= 0.005
      ? buildGameplayXExpression(streamLayout.gameplayTrack, srcWidth, gW, staticGX)
      : String(staticGX);

  const camMotionFilter = buildCameraMotionFilter({
    cameraMotion: input.cameraMotion,
    punchZoomEnabled: input.punchZoomEnabled,
    punchZoomIntensity: input.punchZoomIntensity,
    beatTimestampsSec: input.beatTimestampsSec,
    outW: dims.width,
    outH: topHeight,
    fps,
    durationSec,
  });

  const camChain = `[0:v]split=2[vcam][vgame];[vcam]crop=${camW}:${camH}:${camX}:${camY},scale=${dims.width}:${topHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dims.width}:${topHeight},setsar=1,fps=${fps}${camMotionFilter ? `,${camMotionFilter}` : ""}[cam]`;
  const gameChain = `[vgame]crop=w=${gW}:h=${gH}:x='${xExpr}':y=${gY},scale=${dims.width}:${bottomHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dims.width}:${bottomHeight},setsar=1,fps=${fps}[game]`;

  const seamColor = /^#[0-9A-Fa-f]{6}$/.test(input.seamAccentColor ?? "")
    ? input.seamAccentColor!
    : "#0F172A";

  const postFilters: string[] = [
    `drawbox=x=0:y=${topHeight - 2}:w=${dims.width}:h=4:color=${seamColor}:t=fill`,
  ];
  appendPostRenderFilters(postFilters, input);

  const stackChain = `[cam][game]vstack=inputs=2,${postFilters.join(",")}[vout]`;

  return {
    filterComplex: `${camChain};${gameChain};${stackChain}`,
    videoMapLabel: "[vout]",
    targetWidth: dims.width,
    targetHeight: dims.height,
    topHeight,
    bottomHeight,
    webcamCrop: { x: camX, y: camY, w: camW, h: camH },
    gameplayCrop: { x: staticGX, y: gY, w: gW, h: gH },
  };
}

export interface FullFrameLayoutFilterInput extends VisualEffectsChainParams {
  srcWidth: number;
  srcHeight: number;
  aspectRatio?: AspectRatio;
  customDimensions?: { width?: number | null; height?: number | null } | null;
  cropMode: CropMode;
  customCrop?: CustomCropRect | null;
  cropZoom?: number;
  cropPanX?: number;
  cropPanY?: number;
  streamLayout?: StreamLayoutConfig | null;
  assFilename?: string | null;
  transitionIn?: "none" | "fade";
  transitionOut?: "none" | "fade";
  fadeDur?: number;
  punchZoomEnabled?: boolean;
  punchZoomIntensity?: number;
  cameraMotion?: CameraMotionPreset;
  playbackSpeed?: number;
  outputFps?: 30 | 60;
}

export function buildSubjectFocusFilterComplex(
  input: FullFrameLayoutFilterInput
): {
  filterComplex: string;
  videoMapLabel: string;
  targetWidth: number;
  targetHeight: number;
} {
  const { srcWidth, srcHeight, streamLayout } = input;
  const dims = resolveAspectRatioDimensions(
    input.aspectRatio,
    input.customDimensions
  );
  const fps = input.outputFps ?? 30;
  const durationSec = input.durationSec ?? 30;
  const zoom = Math.max(1, Math.min(3, input.cropZoom ?? 1));
  const panX = Math.max(-0.5, Math.min(0.5, input.cropPanX ?? 0));
  const panY = Math.max(-0.5, Math.min(0.5, input.cropPanY ?? 0));

  let baseFilter: string;
  if (
    streamLayout &&
    srcWidth / Math.max(1, srcHeight) >= dims.ratio &&
    zoom <= 1.005 &&
    Math.abs(panX) <= 0.005 &&
    Math.abs(panY) <= 0.005
  ) {
    const gY = Math.max(
      0,
      Math.min(srcHeight - 16, Math.round(streamLayout.gameplayRect.y * srcHeight))
    );
    const gH = makeEven(
      Math.min(srcHeight - gY, Math.max(16, Math.round(streamLayout.gameplayRect.height * srcHeight)))
    );
    const desiredW = Math.round(gH * dims.ratio);
    const gW = makeEven(Math.min(srcWidth, Math.max(16, desiredW)));
    const fallbackX = Math.max(
      0,
      Math.min(srcWidth - gW, Math.round(streamLayout.gameplayRect.x * srcWidth))
    );
    const xExpr =
      streamLayout.autoTrackGameplay &&
      streamLayout.gameplayTrack &&
      streamLayout.gameplayTrack.length >= 2
        ? buildGameplayXExpression(streamLayout.gameplayTrack, srcWidth, gW, fallbackX)
        : String(fallbackX);
    baseFilter = `crop=w=${gW}:h=${gH}:x='${xExpr}':y=${gY},scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dims.width}:${dims.height},setsar=1`;
  } else {
    const rect = computeCropRect({
      srcWidth,
      srcHeight,
      cropMode: input.cropMode,
      aspectRatio: input.aspectRatio,
      customCrop: input.customCrop,
      customDimensions: input.customDimensions,
      cropZoom: zoom,
      cropPanX: panX,
      cropPanY: panY,
    });
    baseFilter = rect.filterString;
  }

  const filters: string[] = [baseFilter, `fps=${fps}`];
  const motionFilter = buildCameraMotionFilter({
    cameraMotion: input.cameraMotion,
    punchZoomEnabled: input.punchZoomEnabled,
    punchZoomIntensity: input.punchZoomIntensity,
    beatTimestampsSec: input.beatTimestampsSec,
    outW: dims.width,
    outH: dims.height,
    fps,
    durationSec,
  });
  if (motionFilter) filters.push(motionFilter);
  appendPostRenderFilters(filters, input);

  return {
    filterComplex: `[0:v]${filters.join(",")}[vout]`,
    videoMapLabel: "[vout]",
    targetWidth: dims.width,
    targetHeight: dims.height,
  };
}

export function buildBlurBackdropFilterComplex(
  input: FullFrameLayoutFilterInput
): {
  filterComplex: string;
  videoMapLabel: string;
  targetWidth: number;
  targetHeight: number;
} {
  const dims = resolveAspectRatioDimensions(
    input.aspectRatio,
    input.customDimensions
  );
  const fps = input.outputFps ?? 30;
  const durationSec = input.durationSec ?? 30;

  const postFilters: string[] = [`fps=${fps}`];
  const motionFilter = buildCameraMotionFilter({
    cameraMotion: input.cameraMotion,
    punchZoomEnabled: input.punchZoomEnabled,
    punchZoomIntensity: input.punchZoomIntensity,
    beatTimestampsSec: input.beatTimestampsSec,
    outW: dims.width,
    outH: dims.height,
    fps,
    durationSec,
  });
  if (motionFilter) postFilters.push(motionFilter);
  appendPostRenderFilters(postFilters, input);

  const filterComplex = [
    `[0:v]split=2[vbg][vfg]`,
    `[vbg]scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dims.width}:${dims.height},gblur=sigma=22,eq=brightness=-0.12:saturation=0.85,setsar=1[bg]`,
    `[vfg]scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,${postFilters.join(",")}[vout]`,
  ].join(";");

  return {
    filterComplex,
    videoMapLabel: "[vout]",
    targetWidth: dims.width,
    targetHeight: dims.height,
  };
}

export type { LayoutMode };
