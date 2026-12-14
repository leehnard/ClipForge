import { getEnv } from "@/lib/env";
import { GeminiClipAnalysisProvider } from "./gemini-provider";
import { HeuristicClipAnalysisProvider } from "./heuristic-provider";
import { VertexClipAnalysisProvider } from "./vertex-provider";
import type { ClipAnalysisProvider } from "./types";

export function getClipAnalysisProvider(): ClipAnalysisProvider {
  const provider = getEnv().AI_ANALYSIS_PROVIDER;
  switch (provider) {
    case "gemini":
      return new GeminiClipAnalysisProvider();
    case "vertex":
      return new VertexClipAnalysisProvider();
    case "heuristic":
    default:
      return new HeuristicClipAnalysisProvider();
  }
}

export type { ClipAnalysisProvider };
