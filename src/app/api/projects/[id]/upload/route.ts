import { randomUUID } from "crypto";
import path from "path";
import { PassThrough, Readable } from "stream";
import type { ReadableStream as WebReadableStream } from "stream/web";
import Busboy from "busboy";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { createServiceLogger } from "@/lib/logger";
import { enqueueExtractAndTranscribe } from "@/lib/queue/queues";
import {
  serializeProcessingJob,
  serializeProjectSummary,
  serializeSourceVideo,
} from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";
import { handleLocalPathImport } from "@/lib/storage/local-import";
import type { StoredObjectInfo } from "@/lib/storage/types";
import {
  MAX_SUBTITLE_SIZE_BYTES,
  validateSubtitleDescriptor,
  validateUploadFileDescriptor,
} from "@/lib/validation/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createServiceLogger("api-upload");

interface ParsedUploadResult {
  ownershipConfirmed: boolean;
  videoMeta: {
    filename: string;
    mimeType: string;
    stored: StoredObjectInfo;
  } | null;
  subtitleMeta: {
    filename: string;
    stored: StoredObjectInfo;
  } | null;
  validationError: string | null;
}

async function parseMultipartUpload(
  req: Request,
  projectId: string,
  maxUploadBytes: number
): Promise<ParsedUploadResult> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.includes("multipart/form-data")) {
    throw new Error("Expected multipart/form-data upload request.");
  }
  if (!req.body) {
    throw new Error("Empty upload request body.");
  }

  const storage = getStorageAdapter();
  const fields: Record<string, string> = {};
  let videoMeta: ParsedUploadResult["videoMeta"] = null;
  let subtitleMeta: ParsedUploadResult["subtitleMeta"] = null;
  let validationError: string | null = null;
  const uploadTasks: Promise<void>[] = [];
  const uploadedKeys: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const busboy = Busboy({
      headers: { "content-type": contentType },
      limits: {
        files: 2,
        fileSize: maxUploadBytes,
      },
    });

    busboy.on("field", (name, value) => {
      fields[name] = value;
    });

    busboy.on("file", (fieldname, fileStream, info) => {
      const filename = info.filename || "upload.bin";
      const mimeType = info.mimeType || "application/octet-stream";

      if (fieldname === "video") {
        const descriptorCheck = validateUploadFileDescriptor({
          filename,
          mimeType,
          maxUploadSizeBytes: maxUploadBytes,
          ownershipConfirmed: true, // checked definitively once all fields finish
        });

        if (!descriptorCheck.valid) {
          validationError = descriptorCheck.error;
          fileStream.resume();
          return;
        }

        const key = `projects/${projectId}/source/${randomUUID()}${descriptorCheck.extension}`;
        const pass = new PassThrough();
        let truncated = false;
        fileStream.on("limit", () => {
          truncated = true;
          pass.destroy(
            new Error(
              `Video exceeds maximum upload size of ${Math.round(maxUploadBytes / (1024 * 1024))} MB.`
            )
          );
        });

        fileStream.pipe(pass);

        const task = storage
          .putFileFromStream(key, pass, mimeType, maxUploadBytes)
          .then((stored) => {
            if (truncated || stored.sizeBytes <= 0) {
              throw new Error("Uploaded video file was empty or exceeded limit.");
            }
            uploadedKeys.push(stored.key);
            videoMeta = { filename, mimeType, stored };
          })
          .catch((err) => {
            validationError =
              err instanceof Error ? err.message : "Failed to store uploaded video.";
          });

        uploadTasks.push(task);
        return;
      }

      if (fieldname === "subtitle") {
        const ext = path.extname(filename).toLowerCase();
        if (ext !== ".srt" && ext !== ".vtt") {
          validationError = "Optional subtitle sidecar must be an .srt or .vtt file.";
          fileStream.resume();
          return;
        }
        const key = `projects/${projectId}/source/${randomUUID()}${ext}`;
        const pass = new PassThrough();
        fileStream.pipe(pass);

        const task = storage
          .putFileFromStream(
            key,
            pass,
            ext === ".vtt" ? "text/vtt" : "application/x-subrip",
            MAX_SUBTITLE_SIZE_BYTES
          )
          .then((stored) => {
            const subCheck = validateSubtitleDescriptor({
              filename,
              fileSizeBytes: stored.sizeBytes,
            });
            if (!subCheck.valid) {
              validationError = subCheck.error;
              return storage.deleteObject(stored.key);
            }
            uploadedKeys.push(stored.key);
            subtitleMeta = { filename, stored };
            return undefined;
          })
          .catch((err) => {
            validationError =
              err instanceof Error ? err.message : "Failed to store subtitle file.";
          });

        uploadTasks.push(task);
        return;
      }

      fileStream.resume();
    });

    busboy.on("error", (err) => reject(err));
    busboy.on("finish", () => {
      Promise.all(uploadTasks).then(() => resolve(), reject);
    });

    const nodeBody = Readable.fromWeb(req.body as unknown as WebReadableStream);
    nodeBody.on("error", (err) => reject(err));
    nodeBody.pipe(busboy);
  });

  const ownershipConfirmed =
    fields.ownershipConfirmed === "true" || fields.ownershipConfirmed === "1";

  if (!ownershipConfirmed && !validationError) {
    validationError =
      'You must confirm: "I own this video or have the right to edit and export it." before uploading.';
  }

  if (!videoMeta && !validationError) {
    validationError = "Please select a local video file (.mp4, .mov, .webm, or .mkv) to upload.";
  }

  if (validationError) {
    await Promise.all(uploadedKeys.map((k) => storage.deleteObject(k)));
    return {
      ownershipConfirmed,
      videoMeta: null,
      subtitleMeta: null,
      validationError,
    };
  }

  return {
    ownershipConfirmed,
    videoMeta,
    subtitleMeta,
    validationError: null,
  };
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const reqContentType = (req.headers.get("content-type") ?? "").toLowerCase();
  if (reqContentType.includes("application/json")) {
    return handleLocalPathImport({
      req,
      projectId: id,
      userId: user.id,
    });
  }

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
          "The seeded demo project is metadata-only. Create a new project to upload your own video.",
      },
      { status: 400 }
    );
  }

  if (project.sourceVideo) {
    return NextResponse.json(
      { error: "This project already has a source video attached." },
      { status: 409 }
    );
  }

  const env = getEnv();
  const maxBytes = env.MAX_UPLOAD_SIZE_MB * 1024 * 1024;

  let parsed: ParsedUploadResult;
  try {
    parsed = await parseMultipartUpload(req, project.id, maxBytes);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Upload parsing failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  if (parsed.validationError || !parsed.videoMeta) {
    return NextResponse.json(
      { error: parsed.validationError ?? "Upload validation failed." },
      { status: 400 }
    );
  }

  const storage = getStorageAdapter();
  const { videoMeta, subtitleMeta } = parsed;
  const idempotencyKey = `transcribe:${project.id}:${videoMeta.stored.sha256 ?? randomUUID()}`;

  const result = await prisma.$transaction(async (tx) => {
    const sourceVideo = await tx.sourceVideo.create({
      data: {
        projectId: project.id,
        originalFilename: videoMeta.filename,
        mimeType: videoMeta.mimeType,
        fileSizeBytes: BigInt(videoMeta.stored.sizeBytes),
        storageKey: videoMeta.stored.key,
        storageProvider: storage.providerName,
        sha256: videoMeta.stored.sha256 ?? null,
        sidecarSubtitleKey: subtitleMeta?.stored.key ?? null,
      },
    });

    const updatedProject = await tx.project.update({
      where: { id: project.id },
      data: {
        ownershipConfirmed: true,
        ownershipConfirmedAt: new Date(),
        status: "TRANSCRIBING",
      },
      include: {
        sourceVideo: true,
        jobs: { orderBy: { createdAt: "desc" }, take: 3 },
        renderOutputs: { select: { status: true } },
        _count: { select: { clipCandidates: true, renderOutputs: true } },
      },
    });

    const job = await tx.processingJob.create({
      data: {
        projectId: project.id,
        type: "EXTRACT_AND_TRANSCRIBE",
        status: "QUEUED",
        idempotencyKey,
        progress: 0,
        stageLabel: "Transcribing",
        payload: {
          sourceVideoId: sourceVideo.id,
          storageKey: sourceVideo.storageKey,
        },
      },
    });

    return { sourceVideo, updatedProject, job };
  });

  try {
    await enqueueExtractAndTranscribe({
      processingJobId: result.job.id,
      projectId: project.id,
    });

    log.info({
      event: "upload.completed_and_queued",
      projectId: project.id,
      userId: user.id,
      jobId: result.job.id,
      fileSizeBytes: videoMeta.stored.sizeBytes,
    });

    return NextResponse.json(
      {
        project: serializeProjectSummary(result.updatedProject),
        sourceVideo: serializeSourceVideo(result.sourceVideo),
        job: serializeProcessingJob(result.job),
      },
      { status: 201 }
    );
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : "Failed to enqueue background job.";
    await prisma.$transaction([
      prisma.processingJob.update({
        where: { id: result.job.id },
        data: {
          status: "FAILED",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: `Embedded SQLite worker queue unavailable (${errorMessage}). Click Retry on the project page.`,
          completedAt: new Date(),
        },
      }),
      prisma.project.update({
        where: { id: project.id },
        data: { status: "FAILED" },
      }),
    ]);

    log.error({
      event: "upload.enqueue_failed",
      projectId: project.id,
      jobId: result.job.id,
      error: errorMessage,
    });

    return NextResponse.json(
      {
        error:
          "Video uploaded, but the embedded SQLite worker queue could not start. Click Retry on the project page.",
        projectId: project.id,
        jobId: result.job.id,
      },
      { status: 503 }
    );
  }
}
