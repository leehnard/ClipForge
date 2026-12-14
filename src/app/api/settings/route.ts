import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { getEnvWarnings } from "@/lib/env";
import { resolveWhisperCliPath } from "@/lib/ffmpeg/binaries";
import { getEncoderCapabilities } from "@/lib/ffmpeg/encoders";
import { getAppPaths } from "@/lib/paths";
import {
  getWhisperDownloadState,
  listWhisperModels,
} from "@/lib/providers/transcript/whisper-models";
import {
  getPublicRuntimeSettings,
  updateRuntimeSettings,
} from "@/lib/settings/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSettingsSchema = z
  .object({
    transcriptProvider: z
      .enum(["whisper-local", "dev", "gemini", "openai"])
      .optional(),
    whisperModel: z.enum(["tiny", "base", "small"]).optional(),
    agentProvider: z
      .enum([
        "auto",
        "antigravity-sdk",
        "local-ollama",
        "deterministic",
        "gemini",
      ])
      .optional(),
    ollamaBaseUrl: z
      .string()
      .trim()
      .url()
      .refine(
        (v) => v.startsWith("http://") || v.startsWith("https://"),
        "Ollama URL must start with http:// or https://"
      )
      .optional(),
    ollamaModel: z.string().trim().min(1).max(120).optional(),
    videoEncoder: z
      .enum(["auto", "h264_nvenc", "h264_amf", "h264_qsv", "libx264"])
      .optional(),
    defaultExportDir: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((v) => !v.includes("\0"), "Invalid export directory path.")
      .optional(),
    geminiApiKey: z.string().nullable().optional(),
    openaiApiKey: z.string().nullable().optional(),
  })
  .strict();

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const [publicSettings, encoderCapabilities] = await Promise.all([
    getPublicRuntimeSettings(),
    getEncoderCapabilities(),
  ]);
  const paths = getAppPaths();

  return NextResponse.json({
    ...publicSettings,
    settings: publicSettings,
    warnings: getEnvWarnings(),
    encoderCapabilities,
    paths: {
      dataDir: paths.root,
      logsDir: paths.logsDir,
      whisperModelsDir: paths.whisperModelsDir,
      storageDir: paths.storageDir,
    },
    whisper: {
      binaryAvailable: Boolean(resolveWhisperCliPath()),
      models: listWhisperModels(),
      downloadState: getWhisperDownloadState(),
    },
  });
}

export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = patchSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Invalid settings configuration.",
      },
      { status: 400 }
    );
  }

  try {
    await updateRuntimeSettings(parsed.data);
    const publicSettings = await getPublicRuntimeSettings();
    return NextResponse.json({
      ...publicSettings,
      settings: publicSettings,
      warnings: getEnvWarnings(),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to save settings.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
