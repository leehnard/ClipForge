export interface TranscriptWord {
  text: string;
  startSec: number;
  endSec: number;
  speaker?: string;
}

export interface TranscriptSegmentInput {
  segmentIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string | null;
  confidence?: number | null;
  words?: TranscriptWord[];
  provider: string;
}

export interface TranscriptInput {
  audioFilePath: string;
  durationSec: number;
  mimeType: string;
  language?: string | null;
  sidecarSubtitles?: {
    content: string;
    format: "srt" | "vtt";
  } | null;
  signal?: AbortSignal;
  jobId?: string;
}

export interface TranscriptResult {
  provider: string;
  segments: TranscriptSegmentInput[];
  language?: string;
}

export interface TranscriptProvider {
  readonly name: string;
  transcribe(input: TranscriptInput): Promise<TranscriptResult>;
}
