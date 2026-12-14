import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { generateSocialCaptionsForClip } from "@/lib/agents/specialists/social-caption-agent";
import {
  extractSocialCaptions,
  mergeEditPlanJson,
} from "@/lib/candidates/candidate-json";
import { loadSerializedCandidate } from "@/lib/candidates/load-candidate";
import { prisma } from "@/lib/db";
import {
  parseStringArrayJson,
  type CaptionCueOverride,
} from "@/lib/serializers";
import {
  SOCIAL_CAPTION_STYLES,
  SOCIAL_PLATFORMS,
  streamLayoutConfigSchema,
} from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const generateRequestSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS).default("tiktok"),
  styles: z.array(z.enum(SOCIAL_CAPTION_STYLES)).min(1).max(9).optional(),
  includeEmojis: z.boolean().default(true),
  count: z.number().int().min(5).max(10).default(7),
});

const editCaptionSchema = z.object({
  itemId: z.string().min(1).max(80),
  editedCaption: z.string().trim().min(1).max(2400),
});

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
    include: { edit: true },
  });
  if (!candidate) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let socialCaptions = extractSocialCaptions(candidate.editPlanJson);
  if (!socialCaptions) {
    const sl = streamLayoutConfigSchema.safeParse(candidate.suggestedCropJson);
    const captionCues = Array.isArray(candidate.edit?.captionSegmentsJson)
      ? (candidate.edit.captionSegmentsJson as unknown as CaptionCueOverride[])
      : [];
    socialCaptions = generateSocialCaptionsForClip({
      title: candidate.edit?.titleText ?? candidate.title,
      transcriptExcerpt: candidate.transcriptExcerpt,
      captionCues,
      tags: parseStringArrayJson(candidate.tags),
      durationSec: candidate.durationSec,
      isStreaming: sl.success && Boolean(sl.data.webcamRect),
    });
    await prisma.clipCandidate.update({
      where: { id: candidate.id },
      data: {
        editPlanJson: mergeEditPlanJson(candidate.editPlanJson, { socialCaptions }),
      },
    });
  }

  return NextResponse.json({ socialCaptions });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
    include: { edit: true },
  });
  if (!candidate) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = generateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid social caption request." },
      { status: 400 }
    );
  }

  const sl = streamLayoutConfigSchema.safeParse(candidate.suggestedCropJson);
  const captionCues = Array.isArray(candidate.edit?.captionSegmentsJson)
    ? (candidate.edit.captionSegmentsJson as unknown as CaptionCueOverride[])
    : [];

  const socialCaptions = generateSocialCaptionsForClip({
    title: candidate.edit?.titleText ?? candidate.title,
    transcriptExcerpt: candidate.transcriptExcerpt,
    captionCues,
    tags: parseStringArrayJson(candidate.tags),
    durationSec: candidate.durationSec,
    isStreaming: sl.success && Boolean(sl.data.webcamRect),
    platform: parsed.data.platform,
    styles: parsed.data.styles,
    includeEmojis: parsed.data.includeEmojis,
    count: parsed.data.count,
  });

  await prisma.clipCandidate.update({
    where: { id: candidate.id },
    data: {
      editPlanJson: mergeEditPlanJson(candidate.editPlanJson, { socialCaptions }),
    },
  });

  const refreshed = await loadSerializedCandidate(project.id, candidate.id);
  return NextResponse.json({ socialCaptions, candidate: refreshed });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; candidateId: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, candidateId } = await context.params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
  });
  if (!candidate) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = editCaptionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid caption edit." },
      { status: 400 }
    );
  }

  const current = extractSocialCaptions(candidate.editPlanJson);
  if (!current) {
    return NextResponse.json(
      { error: "Generate social captions first before editing." },
      { status: 404 }
    );
  }

  const nextBundle = {
    ...current,
    items: current.items.map((item) =>
      item.id === parsed.data.itemId
        ? { ...item, editedCaption: parsed.data.editedCaption }
        : item
    ),
  };

  await prisma.clipCandidate.update({
    where: { id: candidate.id },
    data: {
      editPlanJson: mergeEditPlanJson(candidate.editPlanJson, {
        socialCaptions: nextBundle,
      }),
    },
  });

  const refreshed = await loadSerializedCandidate(project.id, candidate.id);
  return NextResponse.json({ socialCaptions: nextBundle, candidate: refreshed });
}
