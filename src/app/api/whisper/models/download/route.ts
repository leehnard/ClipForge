import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import {
  deleteWhisperModel,
  downloadWhisperModel,
  getWhisperDownloadState,
  listWhisperModels,
} from "@/lib/providers/transcript/whisper-models";
import { updateRuntimeSettings } from "@/lib/settings/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const downloadSchema = z
  .object({
    modelId: z.enum(["tiny", "base", "small"]).default("base"),
    setActive: z.boolean().optional(),
  })
  .strict();

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let body: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) {
      body = JSON.parse(raw);
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = downloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          'Invalid modelId. Expected "tiny", "base", or "small".',
      },
      { status: 400 }
    );
  }

  try {
    const model = await downloadWhisperModel(parsed.data.modelId);
    if (parsed.data.setActive) {
      await updateRuntimeSettings({ whisperModel: parsed.data.modelId });
    }
    return NextResponse.json({
      model,
      models: listWhisperModels(),
      downloadState: getWhisperDownloadState(),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to download Whisper model.";
    return NextResponse.json(
      {
        error: message,
        downloadState: getWhisperDownloadState(),
      },
      { status: 502 }
    );
  }
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  let modelId = url.searchParams.get("modelId");

  if (!modelId) {
    try {
      const raw = await req.text();
      if (raw.trim()) {
        const parsedBody = JSON.parse(raw) as { modelId?: string };
        modelId = parsedBody.modelId ?? null;
      }
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
  }

  const parsed = z.enum(["tiny", "base", "small"]).safeParse(modelId);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid modelId. Expected "tiny", "base", or "small".' },
      { status: 400 }
    );
  }

  const deleted = await deleteWhisperModel(parsed.data);
  return NextResponse.json({
    deleted,
    models: listWhisperModels(),
  });
}
