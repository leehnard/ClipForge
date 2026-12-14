import { randomUUID } from "crypto";
import path from "path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { parseSubtitles } from "@/lib/providers/transcript/srt-parser";
import { getTranscriptRuntimeStatusAsync } from "@/lib/providers/transcript/status";
import { enqueueExtractAndTranscribe } from "@/lib/queue/queues";
import {
  serializeProcessingJob,
  serializeTranscriptSegment,
} from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import {
  ALLOWED_TRANSCRIPTION_LANGUAGES,
  MAX_SUBTITLE_SIZE_BYTES,
  validateSubtitleDescriptor,
} from "@/lib/validation/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createServiceLogger("api-captions-generate");

const jsonSchema = z.object({
  language: z.enum(ALLOWED_TRANSCRIPTION_LANGUAGES).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    include: { sourceVideo: true },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (project.isDemoData) {
    return NextResponse.json(
      {
        error:
          "Sample demo project uses static metadata. Create a project with a source video to generate captions.",
      },
      { status: 400 }
    );
  }
  if (!project.sourceVideo) {
    return NextResponse.json(
      { error: "Upload or import a source video before generating captions." },
      { status: 400 }
    );
  }

  const contentType = req.headers.get("content-type") ?? "";

  // Branch A: creator uploads an .srt or .vtt subtitle sidecar on an existing project
  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
    }

    const fileEntry = form.get("subtitle");
    if (!fileEntry || typeof fileEntry === "string") {
      return NextResponse.json(
        { error: "Please select an .srt or .vtt subtitle file to import." },
        { status: 400 }
      );
    }

    const rawLang = form.get("language");
    const parsedLang =
      typeof rawLang === "string" &&
      (ALLOWED_TRANSCRIPTION_LANGUAGES as readonly string[]).includes(rawLang)
        ? rawLang
        : project.transcriptionLanguage ?? "auto";

    const descriptorCheck = validateSubtitleDescriptor({
      filename: fileEntry.name || "subtitles.srt",
      fileSizeBytes: fileEntry.size,
    });
    if (!descriptorCheck.valid) {
      return NextResponse.json({ error: descriptorCheck.error }, { status: 400 });
    }
    if (fileEntry.size > MAX_SUBTITLE_SIZE_BYTES) {
      return NextResponse.json(
        { error: "Subtitle file exceeds maximum size of 5 MB." },
        { status: 400 }
      );
    }

    const rawContent = await fileEntry.text();
    const parsedSegments = parseSubtitles(
      rawContent,
      descriptorCheck.format,
      "creator-subtitles"
    );
    if (parsedSegments.length === 0) {
      return NextResponse.json(
        {
          error: `No valid timestamped subtitle cues found in ${path.basename(fileEntry.name || "subtitle")}. Verify .srt/.vtt timestamps cleanly.`,
        },
        { status: 400 }
      );
    }

    const storage = getStorageAdapter();
    const sidecarKey = `projects/${project.id}/source/${randomUUID()}.${descriptorCheck.format}`;
    await storage.putObject(
      sidecarKey,
      rawContent,
      descriptorCheck.format === "vtt" ? "text/vtt" : "application/x-subrip"
    );

    const { segments, updatedCandidatesCount } = await prisma.$transaction(
      async (tx) => {
        await tx.sourceVideo.update({
          where: { id: project.sourceVideo!.id },
          data: { sidecarSubtitleKey: sidecarKey },
        });
        await tx.project.update({
          where: { id: project.id },
          data: { transcriptionLanguage: parsedLang },
        });
        await tx.transcriptSegment.deleteMany({ where: { projectId: project.id } });
        await tx.transcriptSegment.createMany({
          data: parsedSegments.map((seg, idx) => ({
            projectId: project.id,
            segmentIndex: idx,
            startSec: seg.startSec,
            endSec: seg.endSec,
            text: seg.text,
            speaker: seg.speaker ?? null,
            confidence: seg.confidence ?? null,
            provider: "creator-subtitles",
          })),
        });

        const existingCandidates = await tx.clipCandidate.findMany({
          where: { projectId: project.id },
          include: { edit: true },
        });
        let updatedCount = 0;
        for (const cand of existingCandidates) {
          const s = cand.edit?.startSec ?? cand.startSec;
          const e = cand.edit?.endSec ?? cand.endSec;
          const cues = parsedSegments
            .filter((seg) => seg.endSec > s && seg.startSec < e)
            .map((seg, idx) => ({
              id: `cue-${idx + 1}`,
              startSec: Number(Math.max(s, seg.startSec).toFixed(2)),
              endSec: Number(Math.min(e, seg.endSec).toFixed(2)),
              text: seg.text,
            }));
          if (cand.edit && cues.length > 0) {
            await tx.clipEdit.update({
              where: { id: cand.edit.id },
              data: { captionSegmentsJson: cues },
            });
            updatedCount++;
          }
        }

        const storedSegments = await tx.transcriptSegment.findMany({
          where: { projectId: project.id },
          orderBy: { segmentIndex: "asc" },
        });
        return { segments: storedSegments, updatedCandidatesCount: updatedCount };
      }
    );

    log.info({
      event: "captions.imported_subtitle_file",
      projectId: project.id,
      segmentCount: segments.length,
      updatedCandidatesCount,
    });

    return NextResponse.json({
      provider: "creator-subtitles",
      language: parsedLang,
      segmentCount: segments.length,
      updatedCandidatesCount,
      transcriptSegments: segments.map(serializeTranscriptSegment),
    });
  }

  // Branch B: JSON request to run automatic speech-to-text caption generation
  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.trim()) {
      body = JSON.parse(raw) as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = jsonSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid caption generation parameters." },
      { status: 400 }
    );
  }

  const language =
    parsed.data.language ?? project.transcriptionLanguage ?? "auto";
  const transcriptRuntime = await getTranscriptRuntimeStatusAsync();

  // Fail honestly when real speech ASR is not configured — never fake success with dev-local placeholders!
  if (!transcriptRuntime.realAsrConfigured) {
    return NextResponse.json(
      {
        error: transcriptRuntime.guidance,
        code: "ASR_NOT_CONFIGURED",
        transcriptRuntime,
      },
      { status: 422 }
    );
  }

  const existingActive = await prisma.processingJob.findFirst({
    where: {
      projectId: project.id,
      type: "EXTRACT_AND_TRANSCRIBE",
      status: { in: ["QUEUED", "PROCESSING"] },
    },
  });
  if (existingActive) {
    return NextResponse.json(
      {
        error: "A caption transcription job is already in progress for this project.",
        job: serializeProcessingJob(existingActive),
      },
      { status: 409 }
    );
  }

  const job = await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: { transcriptionLanguage: language },
    });
    return tx.processingJob.create({
      data: {
        projectId: project.id,
        type: "EXTRACT_AND_TRANSCRIBE",
        status: "QUEUED",
        idempotencyKey: `captions:${project.id}:${randomUUID()}`,
        progress: 0,
        stageLabel: "Transcribing",
        payload: {
          sourceVideoId: project.sourceVideo!.id,
          language,
          syncExistingClips: true,
        },
      },
    });
  });

  try {
    await enqueueExtractAndTranscribe({
      processingJobId: job.id,
      projectId: project.id,
    });

    log.info({
      event: "captions.asr_queued",
      projectId: project.id,
      jobId: job.id,
      language,
      provider: transcriptRuntime.configuredProvider,
    });

    return NextResponse.json(
      {
        job: serializeProcessingJob(job),
        language,
        transcriptRuntime,
      },
      { status: 202 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Queue unavailable.";
    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        errorCode: "QUEUE_UNAVAILABLE",
        errorMessage: `Unable to queue caption transcription: ${message}`,
        completedAt: new Date(),
      },
    });
    return NextResponse.json(
      {
        error: `Embedded SQLite worker queue unavailable (${message}). Please retry.`,
        jobId: job.id,
      },
      { status: 503 }
    );
  }
}
