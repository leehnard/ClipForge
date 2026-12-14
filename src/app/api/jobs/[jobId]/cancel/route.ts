import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { assertValidJobTransition } from "@/lib/jobs/state-machine";
import { cancelProcessingJob } from "@/lib/queue/queues";
import { serializeProcessingJob } from "@/lib/serializers";

export const runtime = "nodejs";

export async function POST(
  _req: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { jobId } = await context.params;
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    include: {
      project: { select: { id: true, userId: true } },
      renderOutput: true,
    },
  });

  if (!job || job.project.userId !== user.id) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }

  if (job.status !== "QUEUED" && job.status !== "PROCESSING") {
    return NextResponse.json(
      { error: `Job in status ${job.status} cannot be cancelled.` },
      { status: 409 }
    );
  }

  assertValidJobTransition(job.status, "CANCELLED");

  const updated = await cancelProcessingJob(job.id);
  if (!updated) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }

  return NextResponse.json({ job: serializeProcessingJob(updated) });
}
