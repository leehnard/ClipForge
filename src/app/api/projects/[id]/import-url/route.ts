import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { enqueueMediaUrlImport } from "@/lib/queue/queues";
import { serializeProcessingJob } from "@/lib/serializers";
import { validateRemoteMediaUrl } from "@/lib/validation/source-url";

export const runtime = "nodejs";

const log = createServiceLogger("api-import-url");

const importUrlSchema = z.object({
  sourceUrl: z.string().trim().min(8).max(1000),
  ownershipConfirmed: z.boolean(),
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
      { error: "Demo project is read-only. Create a new project to import video." },
      { status: 400 }
    );
  }
  if (project.sourceVideo) {
    return NextResponse.json(
      { error: "This project already has a source video attached." },
      { status: 409 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = importUrlSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid URL import request." }, { status: 400 });
  }

  if (!parsed.data.ownershipConfirmed) {
    return NextResponse.json(
      {
        error:
          'You must confirm: "I own this video or have the right to edit and export it." before importing.',
      },
      { status: 400 }
    );
  }

  const urlCheck = await validateRemoteMediaUrl(parsed.data.sourceUrl);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    return NextResponse.json(
      { error: urlCheck.error ?? "Invalid source media URL." },
      { status: 400 }
    );
  }

  const job = await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: {
        referenceUrl: urlCheck.normalizedUrl,
        ownershipConfirmed: true,
        ownershipConfirmedAt: new Date(),
        status: "UPLOADING",
      },
    });

    return tx.processingJob.create({
      data: {
        projectId: project.id,
        type: "IMPORT_MEDIA_URL",
        status: "QUEUED",
        idempotencyKey: `import-url:${project.id}:${randomUUID()}`,
        progress: 0,
        stageLabel: "Importing authorized source media",
        payload: { sourceUrl: urlCheck.normalizedUrl },
      },
    });
  });

  try {
    await enqueueMediaUrlImport({
      processingJobId: job.id,
      projectId: project.id,
      sourceUrl: urlCheck.normalizedUrl,
    });

    log.info({
      event: "project.import_url_queued",
      projectId: project.id,
      jobId: job.id,
    });

    return NextResponse.json(
      { job: serializeProcessingJob(job) },
      { status: 202 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Queue unavailable.";
    await prisma.$transaction([
      prisma.processingJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: `Unable to queue URL import: ${msg}`,
          completedAt: new Date(),
        },
      }),
      prisma.project.update({
        where: { id: project.id },
        data: { status: "FAILED" },
      }),
    ]);

    return NextResponse.json(
      { error: `Unable to queue media import: ${msg}` },
      { status: 503 }
    );
  }
}
