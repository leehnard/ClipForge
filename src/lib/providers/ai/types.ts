import type { TranscriptChunk } from "@/lib/analysis/chunker";
import type { RawProposedClip } from "@/lib/analysis/schema";

export interface ClipAnalysisChunkRequest {
  projectId: string;
  projectTitle: string;
  videoDurationSec: number;
  chunk: TranscriptChunk;
  totalChunks: number;
}

export interface ClipAnalysisProvider {
  readonly name: string;
  readonly modelName: string;
  proposeClipsForChunk(request: ClipAnalysisChunkRequest): Promise<RawProposedClip[]>;
}
