import { getRuntimeSettings } from "@/lib/settings/store";
import { DevTranscriptProvider } from "./dev-provider";
import { GeminiTranscriptProvider } from "./gemini-provider";
import { OpenAiWhisperTranscriptProvider } from "./openai-provider";
import type { TranscriptProvider } from "./types";
import { WhisperLocalTranscriptProvider } from "./whisper-local-provider";

export async function getTranscriptProvider(): Promise<TranscriptProvider> {
  const settings = await getRuntimeSettings();
  switch (settings.transcriptProvider) {
    case "gemini":
      return new GeminiTranscriptProvider();
    case "openai":
      return new OpenAiWhisperTranscriptProvider();
    case "whisper-local":
      return new WhisperLocalTranscriptProvider();
    case "dev":
    default:
      return new DevTranscriptProvider();
  }
}

export type { TranscriptProvider };
