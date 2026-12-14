export interface TranscriptRuntimeStatus {
  configuredProvider: "whisper-local" | "dev" | "gemini" | "openai";
  realAsrConfigured: boolean;
  activeLabel: string;
  missingEnvVars: string[];
  guidance: string;
}

const PLACEHOLDER_TEXT_REGEX =
  /^Audio segment \d+ \(.*(active audio window|opening speech\/activity window|continuous audio window)/i;

export function isPlaceholderTranscriptText(text: string): boolean {
  return PLACEHOLDER_TEXT_REGEX.test(text.trim());
}

export function isPlaceholderTranscriptSegments(
  segments: Array<{ provider?: string | null; text: string }>
): boolean {
  if (segments.length === 0) return false;
  const placeholderCount = segments.filter(
    (s) => s.provider === "dev-local" || isPlaceholderTranscriptText(s.text)
  ).length;
  return placeholderCount > 0 && placeholderCount >= Math.ceil(segments.length * 0.5);
}
