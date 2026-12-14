"use client";

import React, { useEffect, useMemo, useRef } from "react";
import type { CaptionTheme, CropMode } from "@prisma/client";
import { splitCueIntoBursts } from "@/lib/captions/ass-generator";
import { resolveShowCaptionBackground } from "@/lib/captions/caption-presets";
import { cn } from "@/lib/format";
import type { CaptionCueOverride } from "@/lib/serializers";
import { ALTERNATING_BURST_COLORS } from "@/lib/styles/reference-styles";
import type {
  AspectRatio,
  NormalizedRect,
  RenderSettings,
  StreamLayoutConfig,
} from "@/lib/validation/clip";

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!m) return `rgba(15, 23, 42, ${alpha})`;
  const v = m[1];
  const r = Number.parseInt(v.slice(0, 2), 16);
  const g = Number.parseInt(v.slice(2, 4), 16);
  const b = Number.parseInt(v.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(2)})`;
}

export function findNearestSubjectBox(
  streamLayout: StreamLayoutConfig | null | undefined,
  relTimeSec: number
): NormalizedRect | null {
  const frames = streamLayout?.subjectTrack;
  if (!frames || frames.length === 0) return null;
  let bestFrame = frames[0];
  let bestDist = Math.abs(frames[0].tSec - relTimeSec);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].tSec - relTimeSec);
    if (d < bestDist) {
      bestDist = d;
      bestFrame = frames[i];
    }
  }
  return bestFrame.detected && bestFrame.subjectBox ? bestFrame.subjectBox : null;
}

export function interpolateGameplayX(
  streamLayout: StreamLayoutConfig,
  relTimeSec: number
): number {
  const maxX = Math.max(0, 1 - streamLayout.gameplayRect.width);
  const clampX = (x: number) => Math.max(0, Math.min(maxX, x));

  if (
    !streamLayout.autoTrackGameplay ||
    !streamLayout.gameplayTrack ||
    streamLayout.gameplayTrack.length === 0
  ) {
    return clampX(streamLayout.gameplayRect.x);
  }

  const pts = streamLayout.gameplayTrack;
  const t = Math.max(0, relTimeSec);
  if (t <= pts[0].tSec || pts.length === 1) {
    return clampX(pts[0].x);
  }
  const last = pts[pts.length - 1];
  if (t >= last.tSec) {
    return clampX(last.x);
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (t >= a.tSec && t <= b.tSec) {
      const span = Math.max(0.001, b.tSec - a.tSec);
      const frac = (t - a.tSec) / span;
      return clampX(a.x + frac * (b.x - a.x));
    }
  }
  return clampX(streamLayout.gameplayRect.x);
}

export function computePunchZoomAtTime(
  beatsSec: number[] | undefined,
  relTimeSec: number,
  enabled: boolean | undefined,
  intensity: number | undefined
): number {
  if (!enabled || !beatsSec || beatsSec.length === 0) return 1;
  const delta = Math.max(0.03, Math.min(0.22, (intensity ?? 1.1) - 1));
  for (const b of beatsSec) {
    if (relTimeSec >= b && relTimeSec <= b + 0.85) {
      const rampIn = Math.min(1, (relTimeSec - b) / 0.18);
      const rampOut = Math.min(1, (b + 0.85 - relTimeSec) / 0.22);
      return 1 + delta * rampIn * rampOut;
    }
  }
  return 1;
}

export function isImpactFlashAtTime(
  beatsSec: number[] | undefined,
  relTimeSec: number,
  enabled: boolean | undefined
): boolean {
  if (!enabled || !beatsSec || beatsSec.length === 0) return false;
  return beatsSec.some((b) => relTimeSec >= b && relTimeSec <= b + 0.14);
}

export function getDisplayWordWindow(
  cue: CaptionCueOverride,
  playheadSec: number
): { words: string[]; activeIdx: number } {
  const clean = cue.text.replace(/\s+/g, " ").trim();
  const allWords = clean.split(" ").filter(Boolean);
  if (allWords.length === 0) return { words: [], activeIdx: -1 };

  // Split long cues into <= 32-char visual chunks matching ASS builder
  const chunks: string[][] = [];
  let current: string[] = [];
  let curLen = 0;
  for (const w of allWords) {
    const nextLen = curLen === 0 ? w.length : curLen + 1 + w.length;
    if (current.length > 0 && nextLen > 32) {
      chunks.push(current);
      current = [w];
      curLen = w.length;
    } else {
      current.push(w);
      curLen = nextLen;
    }
  }
  if (current.length > 0) chunks.push(current);

  const totalDur = Math.max(0.25, cue.endSec - cue.startSec);
  const rel = Math.max(0, Math.min(0.9999, (playheadSec - cue.startSec) / totalDur));
  const chunkChars = chunks.map((ch) =>
    ch.reduce((s, w) => s + w.length + 1, 0)
  );
  const totalChars = chunkChars.reduce((a, b) => a + b, 0) || 1;

  let acc = 0;
  let chosenIdx = 0;
  let chunkStartFrac = 0;
  let chunkSpanFrac = 1;
  for (let i = 0; i < chunks.length; i++) {
    const frac = chunkChars[i] / totalChars;
    if (rel <= acc + frac || i === chunks.length - 1) {
      chosenIdx = i;
      chunkStartFrac = acc;
      chunkSpanFrac = Math.max(0.01, frac);
      break;
    }
    acc += frac;
  }

  const activeWords = chunks[chosenIdx] ?? allWords;
  const localRel = Math.max(
    0,
    Math.min(0.9999, (rel - chunkStartFrac) / chunkSpanFrac)
  );
  const activeIdx = Math.min(
    activeWords.length - 1,
    Math.floor(localRel * activeWords.length)
  );
  return { words: activeWords, activeIdx };
}

export function LiveCaptionOverlay({
  activeCue,
  playheadSec,
  captionTheme,
  renderSettings,
}: {
  activeCue: CaptionCueOverride | null;
  playheadSec: number;
  captionTheme: CaptionTheme;
  renderSettings: RenderSettings;
}) {
  if (!activeCue) return null;

  const isSplit = renderSettings.layoutMode === "stream_split";
  const splitPct = Math.round(
    (renderSettings.streamLayout?.splitRatio ?? 0.35) * 100
  );
  const pos = renderSettings.captionPosition ?? "bottom";
  const safePct = Math.max(5, Math.min(12, renderSettings.captionSafeAreaInsetPct ?? 5));
  const fontScale = Math.max(0.75, Math.min(1.4, renderSettings.captionFontScale ?? 1.0));
  const outlinePx = Math.max(1, Math.min(4, Math.round((renderSettings.captionOutlineWidth ?? 6) / 3)));

  // Position caption strictly inside safe area & never overlapping upper webcam seam
  const containerStyle: React.CSSProperties =
    pos === "top"
      ? {
          top: isSplit ? `${Math.min(55, splitPct + 3)}%` : `${safePct + 1}%`,
          paddingLeft: `${safePct}%`,
          paddingRight: `${safePct}%`,
        }
      : pos === "center"
        ? {
            top: "50%",
            transform: "translateY(-50%)",
            paddingLeft: `${safePct}%`,
            paddingRight: `${safePct}%`,
          }
        : {
            bottom: `${safePct + 3}%`,
            paddingLeft: `${safePct}%`,
            paddingRight: `${safePct}%`,
          };

  let displayText = activeCue.text;
  let burstIdx = 0;
  if (renderSettings.captionBurstMode && captionTheme !== "WORD_BY_WORD") {
    const bursts = splitCueIntoBursts(activeCue, 3, 20);
    const hitIdx = bursts.findIndex(
      (b) => playheadSec >= b.startSec && playheadSec <= b.endSec + 0.05
    );
    const resolvedIdx = hitIdx >= 0 ? hitIdx : Math.max(0, bursts.length - 1);
    burstIdx = resolvedIdx;
    displayText = bursts[resolvedIdx]?.text ?? activeCue.text;
  }

  const alternatingColor = renderSettings.captionAlternateColors
    ? ALTERNATING_BURST_COLORS[burstIdx % ALTERNATING_BURST_COLORS.length]
    : null;

  const showBg = resolveShowCaptionBackground(
    captionTheme,
    renderSettings.showCaptionBackground
  );
  const bgOpacity = renderSettings.captionBackgroundOpacity ?? 0.72;
  const bgColorHex = renderSettings.captionBackgroundColor ?? "#0F172A";
  const bgRadius = renderSettings.captionBackgroundRadius ?? 10;
  const bgPadPx = Math.max(2, Math.round((renderSettings.captionBackgroundPadding ?? 10) / 2.2));
  const outlineColor = renderSettings.captionOutlineColor ?? "#000000";
  const shadowPx = Math.max(0, Math.min(8, renderSettings.captionShadowDepth ?? 2));
  const fontFamily = renderSettings.captionFontFamily ?? "DejaVu Sans";
  const fontWeightVal =
    renderSettings.captionFontWeight === "normal"
      ? 500
      : renderSettings.captionFontWeight === "black"
        ? 900
        : 700;
  const lineHeight = renderSettings.captionLineSpacing ?? 1.15;

  const crispOutlineShadow = `${outlinePx}px ${outlinePx}px 0 ${outlineColor}, -${outlinePx}px -${outlinePx}px 0 ${outlineColor}, ${outlinePx}px -${outlinePx}px 0 ${outlineColor}, -${outlinePx}px ${outlinePx}px 0 ${outlineColor}${
    shadowPx > 0 ? `, 0 ${Math.max(1, Math.round(shadowPx * 0.75))}px ${shadowPx + 2}px rgba(0,0,0,0.85)` : ""
  }`;

  const wordWindow =
    captionTheme === "WORD_BY_WORD"
      ? getDisplayWordWindow(activeCue, playheadSec)
      : null;

  const scaledPx = Math.round(
    (captionTheme === "CLEAN" ? 11.5 : 13) * fontScale * 10
  ) / 10;

  const boxStyle: React.CSSProperties = {
    fontSize: `${scaledPx}px`,
    fontFamily: `"${fontFamily}", system-ui, sans-serif`,
    fontWeight: fontWeightVal,
    lineHeight,
    backgroundColor: showBg ? hexToRgba(bgColorHex, bgOpacity) : "transparent",
    borderRadius: showBg ? `${bgRadius}px` : undefined,
    padding: showBg ? `${bgPadPx}px ${Math.round(bgPadPx * 1.8)}px` : "2px 4px",
  };

  const emphasisSet = new Set(
    (renderSettings.emphasisWords ?? []).map((w) =>
      w.toLowerCase().replace(/[^a-z0-9]/g, "")
    )
  );

  const renderWordsWithEmphasis = (text: string, baseColor: string) => {
    const tokens = text.split(/\s+/).filter(Boolean);
    return tokens.map((token, idx) => {
      const normalized = token.toLowerCase().replace(/[^a-z0-9]/g, "");
      const isEmph = normalized.length > 0 && emphasisSet.has(normalized);
      return (
        <React.Fragment key={`${idx}-${token}`}>
          <span
            style={{
              color: isEmph ? renderSettings.captionHighlightColor : baseColor,
              fontWeight: isEmph ? 900 : undefined,
            }}
          >
            {token}
          </span>
          {idx < tokens.length - 1 ? " " : ""}
        </React.Fragment>
      );
    });
  };

  return (
    <div
      data-testid="live-caption-overlay"
      data-caption-position={pos}
      data-caption-theme={captionTheme}
      data-caption-bg={showBg ? "true" : "false"}
      data-caption-preset={renderSettings.captionPreset ?? "custom"}
      data-caption-burst={renderSettings.captionBurstMode ? "true" : "false"}
      style={containerStyle}
      className="pointer-events-none absolute inset-x-0 text-center"
    >
      {captionTheme === "WORD_BY_WORD" && wordWindow ? (
        <span
          style={boxStyle}
          className="inline-flex max-w-full flex-wrap justify-center gap-1 uppercase tracking-tight"
        >
          {wordWindow.words.map((w, idx) => (
            <span
              key={`${idx}-${w}`}
              data-active-word={idx === wordWindow.activeIdx ? "true" : "false"}
              style={{
                color:
                  idx === wordWindow.activeIdx
                    ? renderSettings.captionHighlightColor
                    : renderSettings.captionPrimaryColor,
                textShadow: crispOutlineShadow,
              }}
            >
              {w}
            </span>
          ))}
        </span>
      ) : (
        <span
          style={{
            ...boxStyle,
            color:
              alternatingColor ??
              (captionTheme === "BOLD"
                ? renderSettings.captionPrimaryColor === "#FFFFFF"
                  ? renderSettings.captionHighlightColor
                  : renderSettings.captionPrimaryColor
                : renderSettings.captionPrimaryColor),
            textShadow: !showBg || captionTheme !== "CLEAN" ? crispOutlineShadow : undefined,
          }}
          className={cn(
            "inline-block max-w-full break-words",
            captionTheme === "BOLD" || renderSettings.captionBurstMode
              ? "uppercase tracking-tight"
              : "tracking-normal"
          )}
        >
          {renderWordsWithEmphasis(
            captionTheme === "BOLD" || renderSettings.captionBurstMode
              ? displayText.toUpperCase()
              : displayText,
            alternatingColor ??
              (captionTheme === "BOLD" && renderSettings.captionPrimaryColor === "#FFFFFF"
                ? renderSettings.captionHighlightColor
                : renderSettings.captionPrimaryColor)
          )}
        </span>
      )}
    </div>
  );
}

interface StreamSplitPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  sourceWidth: number;
  sourceHeight: number;
  aspectRatio: AspectRatio;
  cropMode?: CropMode;
  customCrop?: { x: number; y: number; w: number; h: number } | null;
  streamLayout: StreamLayoutConfig | null;
  playheadSec: number;
  clipStartSec: number;
  isPlaying: boolean;
  activeCue: CaptionCueOverride | null;
  captionTheme: CaptionTheme;
  renderSettings: RenderSettings;
}

export function StreamSplitPreview({
  videoRef,
  sourceWidth,
  sourceHeight,
  aspectRatio,
  cropMode = "AUTO",
  customCrop = null,
  streamLayout,
  playheadSec,
  clipStartSec,
  isPlaying,
  activeCue,
  captionTheme,
  renderSettings,
}: StreamSplitPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layoutMode = renderSettings.layoutMode ?? "single";

  const canvasDims = useMemo(() => {
    switch (aspectRatio) {
      case "1:1":
        return { w: 320, h: 320, cssAspect: "aspect-square", styleAspect: "1 / 1" };
      case "4:5":
        return { w: 288, h: 360, cssAspect: "aspect-[4/5]", styleAspect: "4 / 5" };
      case "3:4":
        return { w: 300, h: 400, cssAspect: "aspect-[3/4]", styleAspect: "3 / 4" };
      case "16:9":
        return { w: 480, h: 270, cssAspect: "aspect-video", styleAspect: "16 / 9" };
      case "custom": {
        const cw = Math.max(360, Math.min(1920, renderSettings.customAspectWidth ?? 1080));
        const ch = Math.max(360, Math.min(1920, renderSettings.customAspectHeight ?? 1920));
        const scale = Math.min(480 / cw, 480 / ch);
        return {
          w: Math.max(180, Math.round(cw * scale)),
          h: Math.max(180, Math.round(ch * scale)),
          cssAspect: "",
          styleAspect: `${cw} / ${ch}`,
        };
      }
      case "9:16":
      default:
        return { w: 270, h: 480, cssAspect: "aspect-[9/16]", styleAspect: "9 / 16" };
    }
  }, [aspectRatio, renderSettings.customAspectWidth, renderSettings.customAspectHeight]);

  useEffect(() => {
    const drawCoverCrop = (
      ctx: CanvasRenderingContext2D,
      video: HTMLVideoElement,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
      zoom = 1,
      panX = 0,
      panY = 0
    ) => {
      if (sw <= 2 || sh <= 2 || dw <= 2 || dh <= 2) return;
      const srcAspect = sw / sh;
      const dstAspect = dw / dh;
      let cx = sx;
      let cy = sy;
      let cw = sw;
      let ch = sh;
      if (srcAspect > dstAspect) {
        cw = sh * dstAspect;
        cx = sx + (sw - cw) / 2;
      } else {
        ch = sw / dstAspect;
        cy = sy + (sh - ch) / 2;
      }
      const clampedPanX = Math.max(-0.5, Math.min(0.5, panX));
      const clampedPanY = Math.max(-0.5, Math.min(0.5, panY));
      if (zoom > 1.001) {
        const zw = cw / zoom;
        const zh = ch / zoom;
        cx += (cw - zw) / 2;
        cy += (ch - zh) / 2;
        cw = zw;
        ch = zh;
      }
      const vwFull = video.videoWidth || sourceWidth || 1280;
      const vhFull = video.videoHeight || sourceHeight || 720;
      cx = Math.max(0, Math.min(vwFull - cw, cx + clampedPanX * cw));
      cy = Math.max(0, Math.min(vhFull - ch, cy + clampedPanY * ch));
      ctx.drawImage(video, cx, cy, cw, ch, dx, dy, dw, dh);
    };

    const drawFrame = () => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video || video.readyState < 2) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const vw = video.videoWidth || sourceWidth || 1280;
      const vh = video.videoHeight || sourceHeight || 720;
      const relTime = Math.max(0, (video.currentTime || playheadSec) - clipStartSec);
      const userZoom = Math.max(1, Math.min(3, renderSettings.cropZoom ?? 1));
      const userPanX = Math.max(-0.5, Math.min(0.5, renderSettings.cropPanX ?? 0));
      const userPanY = Math.max(-0.5, Math.min(0.5, renderSettings.cropPanY ?? 0));
      const beatZoom = computePunchZoomAtTime(
        renderSettings.beatTimestampsSec,
        relTime,
        renderSettings.punchZoomEnabled,
        renderSettings.punchZoomIntensity
      );
      let motionZoom = 1;
      let motionPanX = 0;
      switch (renderSettings.cameraMotion ?? "none") {
        case "smooth_zoom_in":
          motionZoom = 1 + Math.min(0.14, relTime * 0.015);
          break;
        case "zoom_out":
          motionZoom = Math.max(1, 1.12 - Math.min(0.12, relTime * 0.012));
          break;
        case "subtle_drift":
          motionPanX = Math.sin(relTime * 0.9) * 0.035;
          motionZoom = 1.05;
          break;
        case "shake":
          motionPanX = Math.sin(relTime * 19) * 0.015;
          motionZoom = 1.04;
          break;
        default:
          break;
      }
      const zoom = userZoom * beatZoom * motionZoom;
      const flashNow = isImpactFlashAtTime(
        renderSettings.beatTimestampsSec,
        relTime,
        renderSettings.impactFlashEnabled
      );

      ctx.save();
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Build composite preview color grading filter
      const filterParts: string[] = [];
      const bVal = 1 + (renderSettings.brightness ?? 0);
      const cVal = renderSettings.contrast ?? 1;
      const sVal = renderSettings.saturation ?? 1;
      if (Math.abs(bVal - 1) > 0.01) filterParts.push(`brightness(${bVal.toFixed(2)})`);
      if (Math.abs(cVal - 1) > 0.01) filterParts.push(`contrast(${cVal.toFixed(2)})`);
      if (Math.abs(sVal - 1) > 0.01) filterParts.push(`saturate(${sVal.toFixed(2)})`);

      switch (renderSettings.colorGradePreset ?? "none") {
        case "cinematic":
          filterParts.push("contrast(1.10) saturate(0.92) sepia(0.08)");
          break;
        case "vibrant_gaming":
          filterParts.push("contrast(1.12) saturate(1.28)");
          break;
        case "warm_vlog":
          filterParts.push("brightness(1.03) saturate(1.12) sepia(0.12)");
          break;
        case "mono_contrast":
          filterParts.push("grayscale(1) contrast(1.22)");
          break;
        default:
          break;
      }
      if (renderSettings.subjectEmphasis === "vignette_pop") {
        filterParts.push("contrast(1.08) saturate(1.12)");
      } else if (renderSettings.subjectEmphasis === "crisp_contrast") {
        filterParts.push("contrast(1.10) saturate(1.15)");
      }
      ctx.filter = filterParts.length > 0 ? filterParts.join(" ") : "none";

      if (layoutMode === "stream_split" && streamLayout) {
        const splitY = Math.round(canvas.height * (streamLayout.splitRatio ?? 0.35));
        const botH = canvas.height - splitY;

        // Upper webcam gets punch-in zoom when enabled; gameplay pan tracks cleanly below
        const cam = streamLayout.webcamRect;
        drawCoverCrop(
          ctx,
          video,
          cam.x * vw,
          cam.y * vh,
          cam.width * vw,
          cam.height * vh,
          0,
          0,
          canvas.width,
          splitY,
          zoom,
          0,
          0
        );

        const trackedX = interpolateGameplayX(streamLayout, relTime);
        const game = streamLayout.gameplayRect;
        drawCoverCrop(
          ctx,
          video,
          trackedX * vw,
          game.y * vh,
          game.width * vw,
          game.height * vh,
          0,
          splitY,
          canvas.width,
          botH,
          userZoom,
          userPanX + motionPanX,
          userPanY
        );

        ctx.filter = "none";
        ctx.fillStyle = renderSettings.seamAccentColor ?? "#0F172A";
        ctx.fillRect(0, splitY - 1, canvas.width, 3);
      } else if (layoutMode === "subject_focus" && streamLayout) {
        const trackedX = interpolateGameplayX(streamLayout, relTime);
        const game = streamLayout.gameplayRect;
        drawCoverCrop(
          ctx,
          video,
          trackedX * vw,
          game.y * vh,
          game.width * vw,
          game.height * vh,
          0,
          0,
          canvas.width,
          canvas.height,
          zoom,
          userPanX + motionPanX,
          userPanY
        );
      } else if (layoutMode === "blur_backdrop") {
        ctx.save();
        ctx.filter = "blur(10px) brightness(0.84) saturate(0.88)";
        drawCoverCrop(ctx, video, 0, 0, vw, vh, 0, 0, canvas.width, canvas.height, 1);
        ctx.restore();

        const fgScale = Math.min(canvas.width / vw, canvas.height / vh);
        const dw = vw * fgScale;
        const dh = vh * fgScale;
        const dx = (canvas.width - dw) / 2;
        const dy = (canvas.height - dh) / 2;
        drawCoverCrop(
          ctx,
          video,
          0,
          0,
          vw,
          vh,
          dx,
          dy,
          dw,
          dh,
          zoom,
          userPanX + motionPanX,
          userPanY
        );
      } else {
        if (cropMode === "CUSTOM" && customCrop) {
          drawCoverCrop(
            ctx,
            video,
            customCrop.x * vw,
            customCrop.y * vh,
            customCrop.w * vw,
            customCrop.h * vh,
            0,
            0,
            canvas.width,
            canvas.height,
            zoom,
            userPanX + motionPanX,
            userPanY
          );
        } else {
          const dstAspect = canvas.width / canvas.height;
          const cropW = Math.min(vw, vh * dstAspect);
          const cropX =
            cropMode === "LEFT"
              ? 0
              : cropMode === "RIGHT"
                ? Math.max(0, vw - cropW)
                : Math.max(0, (vw - cropW) / 2);
          drawCoverCrop(
            ctx,
            video,
            cropX,
            0,
            cropW,
            vh,
            0,
            0,
            canvas.width,
            canvas.height,
            zoom,
            userPanX + motionPanX,
            userPanY
          );
        }
      }

      ctx.filter = "none";

      const vigStrength =
        renderSettings.subjectEmphasis === "vignette_pop"
          ? Math.max(0.42, renderSettings.vignetteStrength ?? 0)
          : (renderSettings.vignetteStrength ?? 0);
      if (vigStrength > 0.02) {
        const grad = ctx.createRadialGradient(
          canvas.width / 2,
          canvas.height / 2,
          canvas.width * 0.25,
          canvas.width / 2,
          canvas.height / 2,
          canvas.height * 0.72
        );
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, vigStrength).toFixed(2)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      if (flashNow) {
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      ctx.restore();
    };

    drawFrame();

    const video = videoRef.current;
    if (!video) return;

    const onSync = () => drawFrame();
    video.addEventListener("seeked", onSync);
    video.addEventListener("loadeddata", onSync);
    video.addEventListener("timeupdate", onSync);

    let rafId = 0;
    if (isPlaying) {
      const loop = () => {
        drawFrame();
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    }

    return () => {
      video.removeEventListener("seeked", onSync);
      video.removeEventListener("loadeddata", onSync);
      video.removeEventListener("timeupdate", onSync);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    videoRef,
    sourceWidth,
    sourceHeight,
    layoutMode,
    cropMode,
    customCrop,
    streamLayout,
    playheadSec,
    clipStartSec,
    isPlaying,
    renderSettings,
  ]);

  const splitPct = Math.round((streamLayout?.splitRatio ?? 0.35) * 100);
  const safePct = Math.max(5, Math.min(12, renderSettings.captionSafeAreaInsetPct ?? 5));
  const cleanWatermark = (renderSettings.watermarkText ?? "").trim();
  const wmPos = renderSettings.watermarkPosition ?? "top-right";

  return (
    <div
      data-testid="stream-split-preview"
      data-layout-mode={layoutMode}
      data-aspect-ratio={aspectRatio}
      style={{
        aspectRatio: canvasDims.styleAspect,
        maxWidth: aspectRatio === "16:9" ? "380px" : "270px",
      }}
      className={cn(
        "relative mx-auto w-full overflow-hidden rounded-xl border border-indigo-400/50 bg-black shadow-2xl",
        canvasDims.cssAspect
      )}
    >
      <canvas
        ref={canvasRef}
        width={canvasDims.w}
        height={canvasDims.h}
        className="block h-full w-full"
      />

      {renderSettings.captionShowSafeAreaGuides && (
        <div
          data-testid="safe-area-guides"
          style={{
            top: `${safePct}%`,
            bottom: `${safePct + 3}%`,
            left: `${safePct}%`,
            right: `${safePct}%`,
          }}
          className="pointer-events-none absolute border border-dashed border-amber-300/70"
        >
          <span className="absolute right-1 top-0.5 rounded bg-black/60 px-1 text-[8px] font-semibold text-amber-200">
            Safe Zone {safePct}%
          </span>
        </div>
      )}

      {layoutMode === "stream_split" && streamLayout && (
        <>
          <div className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-emerald-600/85 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
            Webcam · Top ({splitPct}%)
          </div>
          <div
            style={{ top: `calc(${splitPct}% + 6px)` }}
            className="pointer-events-none absolute left-1.5 rounded bg-indigo-600/85 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white"
          >
            Gameplay · Bottom
          </div>
        </>
      )}

      {cleanWatermark.length > 0 && (
        <div
          data-testid="preview-watermark"
          style={{
            opacity: renderSettings.watermarkOpacity ?? 0.55,
            top: wmPos.startsWith("top") ? `${safePct}%` : undefined,
            bottom: wmPos.startsWith("bottom") ? `${safePct}%` : undefined,
            left: wmPos.endsWith("left") ? `${safePct}%` : undefined,
            right: wmPos.endsWith("right") ? `${safePct}%` : undefined,
          }}
          className="pointer-events-none absolute rounded px-1 py-0.5 text-[10px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]"
        >
          {cleanWatermark}
        </div>
      )}

      <LiveCaptionOverlay
        activeCue={activeCue}
        playheadSec={playheadSec}
        captionTheme={captionTheme}
        renderSettings={renderSettings}
      />
    </div>
  );
}
