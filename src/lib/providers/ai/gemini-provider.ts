import { GoogleGenAI } from "@google/genai";
import { getEnv } from "@/lib/env";
import type { RawProposedClip } from "@/lib/analysis/schema";
import { runGenAiClipAnalysis } from "./genai-shared";
import type { ClipAnalysisChunkRequest, ClipAnalysisProvider } from "./types";

export class GeminiClipAnalysisProvider implements ClipAnalysisProvider {
  readonly name = "gemini";
  readonly modelName: string;
  private readonly apiKey: string;

  constructor() {
    const env = getEnv();
    if (!env.GEMINI_API_KEY) {
      throw new Error(
        "GEMINI_API_KEY is required when AI_ANALYSIS_PROVIDER=gemini."
      );
    }
    this.apiKey = env.GEMINI_API_KEY;
    this.modelName = env.GEMINI_MODEL;
  }

  async proposeClipsForChunk(
    request: ClipAnalysisChunkRequest
  ): Promise<RawProposedClip[]> {
    const client = new GoogleGenAI({ apiKey: this.apiKey });
    return runGenAiClipAnalysis({
      client,
      model: this.modelName,
      request,
    });
  }
}
