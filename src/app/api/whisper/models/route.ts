import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { resolveWhisperCliPath } from "@/lib/ffmpeg/binaries";
import {
  getWhisperDownloadState,
  listWhisperModels,
} from "@/lib/providers/transcript/whisper-models";
import { getRuntimeSettings } from "@/lib/settings/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const settings = await getRuntimeSettings();
  const binaryAvailable = Boolean(resolveWhisperCliPath());

  return NextResponse.json({
    models: listWhisperModels(),
    activeModel: settings.whisperModel,
    binaryAvailable,
    downloadState: getWhisperDownloadState(),
  });
}
