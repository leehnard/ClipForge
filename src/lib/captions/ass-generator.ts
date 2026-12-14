import type { CaptionTheme } from "@prisma/client";
import { resolveShowCaptionBackground } from "@/lib/captions/caption-presets";
import { ALTERNATING_BURST_COLORS } from "@/lib/styles/reference-styles";
import type {
  CaptionAnimationStyle,
  CaptionFontFamily,
  LayoutMode,
  WatermarkPosition,
} from "@/lib/validation/clip";

export interface WordTimingInput {
  word: string;
  startSec: number;
  endSec: number;
}

export interface SourceCaptionInput {
  startSec: number;
  endSec: number;
  text: string;
  wordTimings?: WordTimingInput[];
}

export interface RelativeCaptionCue {
  startSec: number;
  endSec: number;
  text: string;
  wordTimings?: WordTimingInput[];
}

export interface AssGenerationOptions {
  playResX?: number;
  playResY?: number;
  position?: "bottom" | "center" | "top";
  primaryColorHex?: string;
  highlightColorHex?: string;
  emphasisWords?: string[];
  layoutMode?: LayoutMode;
  splitRatio?: number;
  fontScale?: number;
  outlineWidth?: number;
  burstMode?: boolean;
  alternateColors?: boolean;
  safeAreaInsetPct?: number;
  watermarkText?: string;
  watermarkPosition?: WatermarkPosition;
  watermarkOpacity?: number;
  clipDurationSec?: number;
  // Caption Studio options
  showBackground?: boolean | null;
  backgroundColorHex?: string;
  backgroundOpacity?: number;
  backgroundPadding?: number;
  fontFamily?: CaptionFontFamily;
  fontWeight?: "normal" | "bold" | "black";
  outlineColorHex?: string;
  shadowDepth?: number;
  animationStyle?: CaptionAnimationStyle;
  playbackSpeed?: number;
}

export function hexToAssColor(
  hex: string,
  fallback = "&H00FFFFFF",
  opacity01 = 1
): string {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return fallback;
  const clampedOpacity = Math.max(0, Math.min(1, opacity01));
  const alphaHex = Math.round((1 - clampedOpacity) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  const rgb = match[1].toUpperCase();
  const r = rgb.slice(0, 2);
  const g = rgb.slice(2, 4);
  const b = rgb.slice(4, 6);
  return `&H${alphaHex}${b}${g}${r}`;
}

export function formatAssTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const totalCentiseconds = Math.round(safe * 100);
  const cs = totalCentiseconds % 100;
  const totalSec = Math.floor(totalCentiseconds / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);

  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function escapeAssText(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, "\\N")
    .trim();
}

export function wrapCaptionLines(text: string, maxCharsPerLine: number): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return "";

  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  if (lines.length <= 2) {
    return lines.join("\\N");
  }
  const mid = Math.ceil(lines.length / 2);
  return `${lines.slice(0, mid).join(" ")}\\N${lines.slice(mid).join(" ")}`;
}

function splitLongCue(
  cue: RelativeCaptionCue,
  maxCharsPerCue: number,
  maxWordsPerCue = 99
): RelativeCaptionCue[] {
  const clean = cue.text.replace(/\s+/g, " ").trim();
  const words = clean.split(" ").filter(Boolean);
  if (clean.length <= maxCharsPerCue && words.length <= maxWordsPerCue) {
    return [{ ...cue, text: clean }];
  }

  const chunks: string[] = [];
  let bucket: string[] = [];
  let bucketChars = 0;
  for (const w of words) {
    const nextChars = bucketChars === 0 ? w.length : bucketChars + 1 + w.length;
    if (
      bucket.length > 0 &&
      (nextChars > maxCharsPerCue || bucket.length >= maxWordsPerCue)
    ) {
      chunks.push(bucket.join(" "));
      bucket = [w];
      bucketChars = w.length;
    } else {
      bucket.push(w);
      bucketChars = nextChars;
    }
  }
  if (bucket.length > 0) chunks.push(bucket.join(" "));

  const totalDur = Math.max(0.25, cue.endSec - cue.startSec);
  const totalChars = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
  const out: RelativeCaptionCue[] = [];
  let cursor = cue.startSec;

  for (let i = 0; i < chunks.length; i++) {
    const share = chunks[i].length / totalChars;
    const isLast = i === chunks.length - 1;
    const nextEnd = isLast
      ? cue.endSec
      : Math.min(cue.endSec, Number((cursor + totalDur * share).toFixed(2)));
    if (nextEnd > cursor + 0.05) {
      out.push({
        startSec: Number(cursor.toFixed(2)),
        endSec: Number(nextEnd.toFixed(2)),
        text: chunks[i],
        wordTimings: cue.wordTimings?.filter(
          (wt) => wt.endSec > cursor && wt.startSec < nextEnd
        ),
      });
    }
    cursor = nextEnd;
  }

  return out;
}

export function splitCueIntoBursts(
  cue: RelativeCaptionCue,
  maxWordsPerBurst = 3,
  maxCharsPerBurst = 20
): RelativeCaptionCue[] {
  return splitLongCue(cue, maxCharsPerBurst, maxWordsPerBurst);
}

export function buildCaptionCues(
  segments: SourceCaptionInput[],
  clipStartSec: number,
  clipEndSec: number,
  theme: CaptionTheme = "CLEAN"
): RelativeCaptionCue[] {
  const maxCharsPerCue =
    theme === "WORD_BY_WORD" ? 32 : theme === "BOLD" ? 44 : 68;
  const relativeCues: RelativeCaptionCue[] = [];

  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
  for (const seg of sorted) {
    const overlapStart = Math.max(clipStartSec, seg.startSec);
    const overlapEnd = Math.min(clipEndSec, seg.endSec);
    if (overlapEnd - overlapStart < 0.15) continue;

    const cleanText = seg.text.trim();
    if (!cleanText) continue;

    const relWords = seg.wordTimings
      ?.filter((w) => w.endSec > overlapStart && w.startSec < overlapEnd)
      .map((w) => ({
        word: w.word,
        startSec: Number(
          Math.max(0, Math.max(overlapStart, w.startSec) - clipStartSec).toFixed(2)
        ),
        endSec: Number(
          Math.max(0.05, Math.min(overlapEnd, w.endSec) - clipStartSec).toFixed(2)
        ),
      }));

    const relCue: RelativeCaptionCue = {
      startSec: Number((overlapStart - clipStartSec).toFixed(2)),
      endSec: Number((overlapEnd - clipStartSec).toFixed(2)),
      text: cleanText,
      wordTimings: relWords && relWords.length > 0 ? relWords : undefined,
    };

    relativeCues.push(...splitLongCue(relCue, maxCharsPerCue));
  }

  return relativeCues;
}

function normalizeWordToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function applyEmphasisHighlights(
  wrappedAssLine: string,
  emphasisSet: Set<string>,
  highlightAssColor: string
): string {
  if (emphasisSet.size === 0) return wrappedAssLine;
  return wrappedAssLine
    .split("\\N")
    .map((line) =>
      line
        .split(" ")
        .map((token) => {
          const norm = normalizeWordToken(token);
          if (norm && emphasisSet.has(norm)) {
            return `{\\c${highlightAssColor}\\b1}${token}{\\r}`;
          }
          return token;
        })
        .join(" ")
    )
    .join("\\N");
}

function buildWordByWordDialogues(
  cue: RelativeCaptionCue,
  highlightAssColor: string,
  primaryAssColor: string,
  maxCharsPerLine: number
): string[] {
  const words = cue.text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];

  const timings: Array<{ word: string; startSec: number; endSec: number }> = [];
  const wordTimingsMatchText =
    Boolean(cue.wordTimings) &&
    cue.wordTimings!.length === words.length &&
    cue.wordTimings!.every(
      (wt, idx) => normalizeWordToken(wt.word) === normalizeWordToken(words[idx])
    );

  if (wordTimingsMatchText && cue.wordTimings) {
    for (const wt of cue.wordTimings) {
      timings.push({
        word: wt.word.toUpperCase(),
        startSec: wt.startSec,
        endSec: Math.max(wt.startSec + 0.08, wt.endSec),
      });
    }
  } else {
    const totalDur = Math.max(0.25, cue.endSec - cue.startSec);
    const totalChars =
      words.reduce((sum, w) => sum + Math.max(1, w.length), 0) || 1;
    let cursor = cue.startSec;
    for (let i = 0; i < words.length; i++) {
      const share = Math.max(1, words[i].length) / totalChars;
      const isLast = i === words.length - 1;
      const nextEnd = isLast
        ? cue.endSec
        : Math.min(cue.endSec, Number((cursor + totalDur * share).toFixed(2)));
      if (nextEnd > cursor + 0.04) {
        timings.push({
          word: words[i].toUpperCase(),
          startSec: Number(cursor.toFixed(2)),
          endSec: Number(nextEnd.toFixed(2)),
        });
      }
      cursor = nextEnd;
    }
  }

  if (timings.length === 0) {
    const wrapped = wrapCaptionLines(escapeAssText(cue.text.toUpperCase()), maxCharsPerLine);
    return [
      `Dialogue: 0,${formatAssTimestamp(cue.startSec)},${formatAssTimestamp(cue.endSec)},Default,,0,0,0,,${wrapped}`,
    ];
  }

  const lines: string[] = [];
  for (let activeIdx = 0; activeIdx < timings.length; activeIdx++) {
    const renderedWords = timings.map((t, idx) => {
      const safeWord = escapeAssText(t.word);
      if (idx === activeIdx) {
        return `{\\c${highlightAssColor}\\b1\\fscx108\\fscy108}${safeWord}{\\r}`;
      }
      return `{\\c${primaryAssColor}}${safeWord}`;
    });

    // Insert line break roughly halfway if the phrase exceeds maxCharsPerLine
    const joinedLength = timings.reduce((s, t) => s + t.word.length + 1, 0);
    let formattedText: string;
    if (joinedLength > maxCharsPerLine && renderedWords.length > 2) {
      const mid = Math.ceil(renderedWords.length / 2);
      formattedText = `${renderedWords.slice(0, mid).join(" ")}\\N${renderedWords.slice(mid).join(" ")}`;
    } else {
      formattedText = renderedWords.join(" ");
    }

    const active = timings[activeIdx];
    lines.push(
      `Dialogue: 0,${formatAssTimestamp(active.startSec)},${formatAssTimestamp(active.endSec)},Default,,0,0,0,,${formattedText}`
    );
  }

  return lines;
}

export function generateAssSubtitle(
  cues: RelativeCaptionCue[],
  theme: CaptionTheme,
  title = "ClipForge Captions",
  options?: AssGenerationOptions
): string {
  const playResX = options?.playResX ?? 1080;
  const playResY = options?.playResY ?? 1920;
  const position = options?.position ?? "bottom";
  const alignment = position === "top" ? 8 : position === "center" ? 5 : 2;
  const safePct = Math.max(5, Math.min(12, options?.safeAreaInsetPct ?? 5));

  const isLandscape = playResX > playResY;
  const isSquare = playResX === playResY;
  const isStreamSplit = options?.layoutMode === "stream_split";
  const splitPx = isStreamSplit
    ? Math.round(playResY * Math.max(0.22, Math.min(0.5, options?.splitRatio ?? 0.35)))
    : 0;

  const safeTopFloor = Math.round((playResY * safePct) / 100) + 24;
  const safeBotFloor = Math.round((playResY * safePct) / 100) + 40;

  const baseMarginV = isStreamSplit
    ? position === "top"
      ? splitPx + 36 // Place safely just below webcam/gameplay seam so streamer face isn't occluded
      : position === "center"
        ? 24
        : Math.max(safeBotFloor, theme === "CLEAN" ? 200 : 220)
    : position === "center"
      ? 24
      : position === "top"
        ? Math.max(safeTopFloor, isLandscape ? 64 : 120)
        : isLandscape
          ? 85
          : isSquare
            ? 120
            : Math.max(safeBotFloor, theme === "CLEAN" ? 240 : 280);

  const isBold = theme === "BOLD" || theme === "WORD_BY_WORD";
  const fontScale = Math.max(0.75, Math.min(1.4, options?.fontScale ?? 1.0));
  const baseFontSize = isLandscape
    ? isBold
      ? 54
      : 42
    : isBold
      ? 70
      : 52;
  const fontSize = Math.round(baseFontSize * fontScale);
  const fontFamily = options?.fontFamily ?? "DejaVu Sans";
  const fontWeight = options?.fontWeight ?? (isBold ? "bold" : "normal");
  const assBoldFlag = fontWeight === "normal" ? 0 : -1;
  const speed = Math.max(0.5, Math.min(2, options?.playbackSpeed ?? 1));

  const showBg = resolveShowCaptionBackground(theme, options?.showBackground);
  const outlineWidth = Math.max(2, Math.min(10, Math.round(options?.outlineWidth ?? 6)));
  const bgPadding = Math.max(4, Math.min(24, Math.round(options?.backgroundPadding ?? 14)));
  const bgOpacity = Math.max(0.1, Math.min(1, options?.backgroundOpacity ?? 0.72));
  const bgColorHex = options?.backgroundColorHex ?? "#121212";
  const outlineColorHex = options?.outlineColorHex ?? "#000000";
  const shadowDepth = Math.max(
    0,
    Math.min(8, Math.round(options?.shadowDepth ?? (showBg ? 0 : 3)))
  );

  const marginLR = Math.max(
    Math.round((playResX * safePct) / 100),
    isBold ? 64 : 72
  );

  const maxCharsPerLine = options?.burstMode
    ? 20
    : isLandscape
      ? isBold
        ? 34
        : 48
      : isBold
        ? 22
        : 34;

  // Preserve exact legacy default colors when custom options are not supplied
  const boldDefaultHex = "#FFE826";
  const cleanDefaultHex = "#FFFFFF";
  const primaryHex =
    options?.primaryColorHex ??
    (theme === "BOLD" ? boldDefaultHex : cleanDefaultHex);
  const highlightHex = options?.highlightColorHex ?? boldDefaultHex;

  const primaryAss = hexToAssColor(primaryHex, "&H00FFFFFF");
  const highlightAss = hexToAssColor(highlightHex, "&H0026E8FF");
  const outlineAss = hexToAssColor(outlineColorHex, "&H00000000");
  const bgPlateAss = hexToAssColor(bgColorHex, "&H47121212", bgOpacity);

  const animationStyle = options?.animationStyle ?? "none";
  const isKaraokeSweep = animationStyle === "karaoke" && theme !== "WORD_BY_WORD";
  const stylePrimary = isKaraokeSweep ? highlightAss : primaryAss;
  const styleSecondary = isKaraokeSweep ? primaryAss : "&H00FFFFFF";

  // ASS BorderStyle: 3 = opaque box using OutlineColour/BackColour + Outline padding; 1 = text outline + drop shadow only
  const borderStyle = showBg ? 3 : 1;
  const effectiveOutline = showBg ? bgPadding : outlineWidth;
  const styleOutlineColor = showBg ? bgPlateAss : outlineAss;
  const styleBackColor = showBg ? bgPlateAss : "&H90000000";
  const styleLine = `Style: Default,${fontFamily},${fontSize},${stylePrimary},${styleSecondary},${styleOutlineColor},${styleBackColor},${assBoldFlag},0,0,0,100,100,0,0,${borderStyle},${effectiveOutline},${shadowDepth},${alignment},${marginLR},${marginLR},${baseMarginV},1`;

  const styles = [styleLine];
  const cleanWatermark = (options?.watermarkText ?? "").trim();
  if (cleanWatermark.length > 0) {
    const wmOpacity = Math.max(0.2, Math.min(0.85, options?.watermarkOpacity ?? 0.55));
    const wmAlphaHex = Math.round((1 - wmOpacity) * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
    const wmPos = options?.watermarkPosition ?? "top-right";
    const wmAlign =
      wmPos === "top-left"
        ? 7
        : wmPos === "top-right"
          ? 9
          : wmPos === "bottom-left"
            ? 1
            : 3;
    const wmMarginV = Math.max(Math.round((playResY * safePct) / 100), 64);
    styles.push(
      `Style: Watermark,DejaVu Sans,30,&H${wmAlphaHex}FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,1,${wmAlign},${marginLR},${marginLR},${wmMarginV},1`
    );
  }

  const header = [
    "[Script Info]",
    `Title: ${title.replace(/\r?\n/g, " ")}`,
    "ScriptType: v4.00+",
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...styles,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const emphasisSet = new Set(
    (options?.emphasisWords ?? []).map(normalizeWordToken).filter(Boolean)
  );

  // Scale cue timestamps when slow-motion / speed-up is active so captions stay synced to stretched audio
  const speedScaledCues =
    Math.abs(speed - 1) > 0.005
      ? cues.map((c) => ({
          ...c,
          startSec: Number((c.startSec / speed).toFixed(3)),
          endSec: Number((c.endSec / speed).toFixed(3)),
          wordTimings: c.wordTimings?.map((w) => ({
            ...w,
            startSec: Number((w.startSec / speed).toFixed(3)),
            endSec: Number((w.endSec / speed).toFixed(3)),
          })),
        }))
      : cues;

  const effectiveCues =
    options?.burstMode && theme !== "WORD_BY_WORD"
      ? speedScaledCues.flatMap((c) => splitCueIntoBursts(c, 3, 20))
      : speedScaledCues;

  const animPrefix =
    animationStyle === "pop"
      ? "{\\fscx92\\fscy92\\t(0,95,\\fscx104\\fscy104)\\t(95,180,\\fscx100\\fscy100)}"
      : animationStyle === "fade"
        ? "{\\fad(110,80)}"
        : animationStyle === "slide_up"
          ? "{\\fad(90,60)\\fscy94\\t(0,110,\\fscy100)}"
          : "";

  const events: string[] = [];
  let cueColorIdx = 0;

  for (const cue of effectiveCues) {
    if (cue.endSec <= cue.startSec || cue.text.trim().length === 0) continue;

    if (theme === "WORD_BY_WORD") {
      events.push(
        ...buildWordByWordDialogues(
          cue,
          highlightAss,
          primaryAss,
          maxCharsPerLine
        )
      );
      continue;
    }

    const display = isBold || options?.burstMode ? cue.text.toUpperCase() : cue.text;
    const burstColorHex =
      ALTERNATING_BURST_COLORS[cueColorIdx % ALTERNATING_BURST_COLORS.length];
    cueColorIdx++;

    if (isKaraokeSweep) {
      const words = display.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
      const totalCs = Math.max(20, Math.round((cue.endSec - cue.startSec) * 100));
      const perWordCs = Math.max(8, Math.round(totalCs / Math.max(1, words.length)));
      const karaokeText = words
        .map((w) => `{\\k${perWordCs}}${escapeAssText(w)}`)
        .join(" ");
      events.push(
        `Dialogue: 0,${formatAssTimestamp(cue.startSec)},${formatAssTimestamp(cue.endSec)},Default,,0,0,0,,${karaokeText}`
      );
      continue;
    }

    const escaped = escapeAssText(display);
    const wrapped = wrapCaptionLines(
      escaped.replace(/\\N/g, " "),
      maxCharsPerLine
    );
    const styled = applyEmphasisHighlights(wrapped, emphasisSet, highlightAss);

    const coloredText = options?.alternateColors
      ? `${animPrefix}{\\c${hexToAssColor(burstColorHex, "&H00FFFFFF")}}${styled}`
      : `${animPrefix}${styled}`;

    events.push(
      `Dialogue: 0,${formatAssTimestamp(cue.startSec)},${formatAssTimestamp(cue.endSec)},Default,,0,0,0,,${coloredText}`
    );
  }

  if (cleanWatermark.length > 0) {
    const rawDur = Math.max(1, options?.clipDurationSec ?? 60);
    const endSec = Math.max(1, rawDur / speed);
    events.push(
      `Dialogue: 1,0:00:00.00,${formatAssTimestamp(endSec)},Watermark,,0,0,0,,${escapeAssText(cleanWatermark)}`
    );
  }

  return [...header, ...events, ""].join("\n");
}
