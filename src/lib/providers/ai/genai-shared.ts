import { GoogleGenAI } from "@google/genai";
import {
  CLIP_ANALYSIS_JSON_SCHEMA,
  clipAnalysisResponseSchema,
  type RawProposedClip,
} from "@/lib/analysis/schema";
import type { ClipAnalysisChunkRequest } from "./types";

const CLIP_ANALYSIS_SYSTEM_INSTRUCTION = `You are a short-form video editor and highlight analyst.
Analyze the chronological transcript chunk and propose self-contained vertical short-form clips (15 to 60 seconds each unless the source is shorter).
Rules:
1. Only propose timestamps (startSec, endSec) that fall directly within the provided transcript segments.
2. Never invent, alter, or fabricate dialogue or events not present in the transcript.
3. Avoid heavily overlapping candidates unless they offer genuinely distinct standalone value.
4. Favor strong opening hooks, emotional shifts, surprising statements, clear takeaways, memorable quotes, or comedic payoffs.
5. Output strictly valid JSON conforming to the provided schema.`;

export function formatTranscriptChunkPrompt(request: ClipAnalysisChunkRequest): string {
  const lines = request.chunk.segments.map((seg) => {
    const speakerPrefix = seg.speaker ? `[${seg.speaker}] ` : "";
    return `[${seg.startSec.toFixed(2)}s - ${seg.endSec.toFixed(2)}s] ${speakerPrefix}${seg.text}`;
  });

  return [
    `Project: ${request.projectTitle}`,
    `Total Video Duration: ${request.videoDurationSec.toFixed(2)}s`,
    `Chunk ${request.chunk.chunkIndex + 1} of ${request.totalChunks} (${request.chunk.startSec.toFixed(2)}s - ${request.chunk.endSec.toFixed(2)}s)`,
    "",
    "Transcript segments:",
    ...lines,
  ].join("\n");
}

export async function runGenAiClipAnalysis(params: {
  client: GoogleGenAI;
  model: string;
  request: ClipAnalysisChunkRequest;
}): Promise<RawProposedClip[]> {
  const interaction = await params.client.interactions.create({
    model: params.model,
    system_instruction: CLIP_ANALYSIS_SYSTEM_INSTRUCTION,
    input: formatTranscriptChunkPrompt(params.request),
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: CLIP_ANALYSIS_JSON_SCHEMA,
    },
    store: false,
  });

  const rawText = interaction.output_text;
  if (!rawText) {
    throw new Error("AI clip analysis returned an empty response.");
  }

  let jsonData: unknown;
  try {
    jsonData = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `AI clip analysis returned invalid JSON: ${err instanceof Error ? err.message : "parse error"}`
    );
  }

  const parsed = clipAnalysisResponseSchema.safeParse(jsonData);
  if (!parsed.success) {
    throw new Error(
      `AI clip analysis JSON failed schema validation: ${parsed.error.issues[0]?.message ?? "invalid structure"}`
    );
  }

  return parsed.data.candidates;
}
