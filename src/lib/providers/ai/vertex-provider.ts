import { GoogleGenAI } from "@google/genai";
import { getEnv } from "@/lib/env";
import type { RawProposedClip } from "@/lib/analysis/schema";
import { runGenAiClipAnalysis } from "./genai-shared";
import type { ClipAnalysisChunkRequest, ClipAnalysisProvider } from "./types";

export class VertexClipAnalysisProvider implements ClipAnalysisProvider {
  readonly name = "vertex";
  readonly modelName: string;
  private readonly project: string;
  private readonly location: string;

  constructor() {
    const env = getEnv();
    if (!env.GOOGLE_CLOUD_PROJECT) {
      throw new Error(
        "GOOGLE_CLOUD_PROJECT is required when AI_ANALYSIS_PROVIDER=vertex."
      );
    }
    this.project = env.GOOGLE_CLOUD_PROJECT;
    this.location = env.GOOGLE_CLOUD_LOCATION || "us-central1";
    this.modelName = env.GEMINI_MODEL;
  }

  async proposeClipsForChunk(
    request: ClipAnalysisChunkRequest
  ): Promise<RawProposedClip[]> {
    const client = new GoogleGenAI({
      vertexai: true,
      project: this.project,
      location: this.location,
    });
    return runGenAiClipAnalysis({
      client,
      model: this.modelName,
      request,
    });
  }
}
