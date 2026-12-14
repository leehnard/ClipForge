import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createServiceLogger } from "@/lib/logger";
import { loadDashboardPayload } from "@/lib/project-queries";
import { serializeProjectSummary } from "@/lib/serializers";
import {
  createProjectSchema,
  validateReferenceUrl,
} from "@/lib/validation/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createServiceLogger("api-projects");

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const payload = await loadDashboardPayload(user.id);
  return NextResponse.json(payload);
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = createProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid project data." },
      { status: 400 }
    );
  }

  const refValidation = validateReferenceUrl(parsed.data.referenceUrl);
  if (!refValidation.valid) {
    return NextResponse.json({ error: refValidation.error }, { status: 400 });
  }

  const project = await prisma.project.create({
    data: {
      userId: user.id,
      title: parsed.data.title,
      description: parsed.data.description?.trim() || null,
      referenceUrl: refValidation.normalized,
      editingInstructions: parsed.data.editingInstructions?.trim() || null,
      targetPlatform: parsed.data.targetPlatform,
      outputAspectRatio: parsed.data.outputAspectRatio,
      editingStyle: parsed.data.editingStyle,
      defaultCaptionTheme: parsed.data.defaultCaptionTheme,
      desiredClipCount: parsed.data.desiredClipCount,
      transcriptionLanguage: parsed.data.transcriptionLanguage ?? null,
      autoRenderApproved: parsed.data.autoRenderApproved,
      thumbnailUrl: parsed.data.thumbnailUrl?.trim() || null,
      ownershipConfirmed: false,
      isDemoData: false,
      status: "DRAFT",
    },
    include: {
      sourceVideo: true,
      jobs: true,
      renderOutputs: { select: { status: true } },
      _count: { select: { clipCandidates: true, renderOutputs: true } },
    },
  });

  log.info({
    event: "project.created",
    projectId: project.id,
    userId: user.id,
    targetPlatform: project.targetPlatform,
    outputAspectRatio: project.outputAspectRatio,
  });

  return NextResponse.json(
    { project: serializeProjectSummary(project) },
    { status: 201 }
  );
}
