import { chunkTranscriptSegments, type TimelineSegment } from "./chunker";
import {
  validateAndGroundCandidates,
  type ValidatedClipCandidate,
} from "./validator";
import type { RawProposedClip } from "./schema";
import type { ClipAnalysisProvider } from "@/lib/providers/ai/types";

export interface ClipAnalysisRunInput {
  projectId: string;
  projectTitle: string;
  videoDurationSec: number;
  segments: TimelineSegment[];
  targetMinCandidates?: number;
  targetMaxCandidates?: number;
}

export interface ClipAnalysisRunResult {
  provider: string;
  model: string;
  chunksProcessed: number;
  candidates: ValidatedClipCandidate[];
}

export async function analyzeTranscriptForClips(
  input: ClipAnalysisRunInput,
  provider: ClipAnalysisProvider
): Promise<ClipAnalysisRunResult> {
  const chunks = chunkTranscriptSegments(input.segments, {
    chunkDurationSec: 300,
    overlapSec: 30,
  });

  if (chunks.length === 0) {
    return {
      provider: provider.name,
      model: provider.modelName,
      chunksProcessed: 0,
      candidates: [],
    };
  }

  const allRaw: RawProposedClip[] = [];
  for (const chunk of chunks) {
    const proposed = await provider.proposeClipsForChunk({
      projectId: input.projectId,
      projectTitle: input.projectTitle,
      videoDurationSec: input.videoDurationSec,
      chunk,
      totalChunks: chunks.length,
    });
    allRaw.push(...proposed);
  }

  const candidates = validateAndGroundCandidates(allRaw, input.segments, {
    videoDurationSec: input.videoDurationSec,
    minClipSec: 15,
    maxClipSec: 60,
    maxCandidates: input.targetMaxCandidates ?? 15,
  });

  return {
    provider: provider.name,
    model: provider.modelName,
    chunksProcessed: chunks.length,
    candidates,
  };
}
