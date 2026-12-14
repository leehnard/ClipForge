import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import {
  extractCreativeSuggestions,
  mergeEditPlanJson,
} from "@/lib/candidates/candidate-json";
import { loadSerializedCandidate } from "@/lib/candidates/load-candidate";
import { prisma } from "@/lib/db";
import { runCreativeReviewForClip } from "@/lib/agents/specialists/creative-review-agent";
import type { CaptionCueOverride } from "@/lib/serializers";
import {
  DEFAULT_RENDER_SETTINGS,
  renderSettingsSchema,
  streamLayoutConfigSchema,
  validateClipEditConstraints,
  type AspectRatio,
  type CreativeSuggestion,
  type RenderSettings,
} from "@/lib/validation/clip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const suggestionActionSchema = z.object({
  action: z.enum(["generate", "apply", "dismiss"]).default("generate"),
  suggestionId: z.string().min(1).max(80).optional(),
});

async function buildSuggestionsForCandidate(
  candidateId: string,
  projectId: string,
  preserveExisting: boolean
) {
  const row = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId },
    include: {
      edit: true,
      project: { include: { sourceVideo: true } },
    },
  });
  if (!row) return null;

  const existingSuggestions = extractCreativeSuggestions(row.editPlanJson);
  const parsedRs = renderSettingsSchema.safeParse(
    row.edit?.renderSettingsJson ?? {}
  );
  const rs = parsedRs.success ? parsedRs.data : { ...DEFAULT_RENDER_SETTINGS };
  const parsedSl = streamLayoutConfigSchema.safeParse(row.suggestedCropJson);
  const captionCues = Array.isArray(row.edit?.captionSegmentsJson)
    ? (row.edit.captionSegmentsJson as unknown as CaptionCueOverride[])
    : [];

  const suggestions = runCreativeReviewForClip({
    candidateId: row.id,
    startSec: row.edit?.startSec ?? row.startSec,
    endSec: row.edit?.endSec ?? row.endSec,
    title: row.edit?.titleText ?? row.title,
    transcriptExcerpt: row.transcriptExcerpt,
    score: row.score,
    aspectRatio: row.edit?.aspectRatio ?? row.suggestedAspectRatio,
    cropMode: row.edit?.cropMode ?? row.suggestedCropMode,
    captionTheme: row.edit?.captionTheme ?? "CLEAN",
    normalizeAudio: row.edit?.normalizeAudio ?? true,
    sourceWidth: row.project.sourceVideo?.width,
    sourceHeight: row.project.sourceVideo?.height,
    renderSettings: rs,
    streamLayout: parsedSl.success ? parsedSl.data : null,
    captionCues,
    existingSuggestions: preserveExisting ? existingSuggestions : [],
  });

  await prisma.clipCandidate.update({
    where: { id: row.id },
    data: {
      editPlanJson: mergeEditPlanJson(row.editPlanJson, {
        creativeSuggestions: suggestions,
      }),
    },
  });

  return suggestions;
}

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

  const row = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
  });
  if (!row) {
    return NextResponse.json({ error: "Clip candidate not found." }, { status: 404 });
  }

  let suggestions = extractCreativeSuggestions(row.editPlanJson);
  if (suggestions.length === 0) {
    suggestions = (await buildSuggestionsForCandidate(row.id, project.id, false)) ?? [];
  }

  return NextResponse.json({ suggestions });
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
    include: { sourceVideo: true },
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
  const parsed = suggestionActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid suggestion action." },
      { status: 400 }
    );
  }

  const { action, suggestionId } = parsed.data;
  if (action === "generate") {
    const suggestions =
      (await buildSuggestionsForCandidate(candidate.id, project.id, true)) ?? [];
    const refreshed = await loadSerializedCandidate(project.id, candidate.id);
    return NextResponse.json({ suggestions, candidate: refreshed });
  }

  if (!suggestionId) {
    return NextResponse.json(
      { error: "suggestionId is required for apply or dismiss." },
      { status: 400 }
    );
  }

  const currentSuggestions = extractCreativeSuggestions(candidate.editPlanJson);
  const target: CreativeSuggestion | undefined = currentSuggestions.find(
    (s) => s.id === suggestionId
  );
  if (!target) {
    return NextResponse.json({ error: "Suggestion not found." }, { status: 404 });
  }

  if (action === "dismiss") {
    const nextList = currentSuggestions.map((s) =>
      s.id === suggestionId ? { ...s, status: "dismissed" as const } : s
    );
    await prisma.clipCandidate.update({
      where: { id: candidate.id },
      data: {
        editPlanJson: mergeEditPlanJson(candidate.editPlanJson, {
          creativeSuggestions: nextList,
        }),
      },
    });
    const refreshed = await loadSerializedCandidate(project.id, candidate.id);
    return NextResponse.json({ suggestions: nextList, candidate: refreshed });
  }

  // Apply explicit user-confirmed suggestion patch without changing APPROVED status
  const parsedRs = renderSettingsSchema.safeParse(
    candidate.edit?.renderSettingsJson ?? {}
  );
  const currentRs = parsedRs.success ? parsedRs.data : { ...DEFAULT_RENDER_SETTINGS };
  const nextRs: RenderSettings = {
    ...currentRs,
    ...(target.patch.renderSettings ?? {}),
  };
  if (nextRs.layoutMode === "stream_split" && !nextRs.streamLayout) {
    const fallbackSl = streamLayoutConfigSchema.safeParse(
      candidate.suggestedCropJson
    );
    if (fallbackSl.success) {
      nextRs.streamLayout = fallbackSl.data;
    } else {
      nextRs.layoutMode = currentRs.layoutMode;
    }
  }

  const nextStart = target.patch.startSec ?? candidate.edit?.startSec ?? candidate.startSec;
  const nextEnd = target.patch.endSec ?? candidate.edit?.endSec ?? candidate.endSec;
  const nextCropMode = target.patch.cropMode ?? candidate.edit?.cropMode ?? candidate.suggestedCropMode;
  const nextTheme = target.patch.captionTheme ?? candidate.edit?.captionTheme ?? "CLEAN";
  const nextRatio: AspectRatio =
    target.patch.aspectRatio ??
    (candidate.edit?.aspectRatio as AspectRatio | undefined) ??
    "9:16";

  const validation = validateClipEditConstraints(
    {
      startSec: nextStart,
      endSec: nextEnd,
      titleText: candidate.edit?.titleText ?? candidate.title,
      captionTheme: nextTheme,
      cropMode: nextCropMode,
      aspectRatio: nextRatio,
      customCropX: target.patch.customCropX ?? candidate.edit?.customCropX,
      customCropY: target.patch.customCropY ?? candidate.edit?.customCropY,
      customCropWidth: target.patch.customCropWidth ?? candidate.edit?.customCropWidth,
      customCropHeight: target.patch.customCropHeight ?? candidate.edit?.customCropHeight,
      normalizeAudio: candidate.edit?.normalizeAudio ?? true,
      renderSettings: nextRs,
    },
    project.sourceVideo?.durationSec
  );

  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.errors[0] ?? "Suggested adjustment violates clip bounds." },
      { status: 400 }
    );
  }

  const nextSuggestions = currentSuggestions.map((s) =>
    s.id === suggestionId ? { ...s, status: "applied" as const } : s
  );

  await prisma.$transaction(async (tx) => {
    await tx.clipEdit.upsert({
      where: { candidateId: candidate.id },
      update: {
        startSec: nextStart,
        endSec: nextEnd,
        cropMode: nextCropMode,
        captionTheme: nextTheme,
        aspectRatio: nextRatio,
        ...(target.patch.customCropX !== undefined
          ? { customCropX: target.patch.customCropX }
          : {}),
        ...(target.patch.customCropY !== undefined
          ? { customCropY: target.patch.customCropY }
          : {}),
        ...(target.patch.customCropWidth !== undefined
          ? { customCropWidth: target.patch.customCropWidth }
          : {}),
        ...(target.patch.customCropHeight !== undefined
          ? { customCropHeight: target.patch.customCropHeight }
          : {}),
        renderSettingsJson: JSON.parse(
          JSON.stringify(nextRs)
        ) as Prisma.InputJsonValue,
      },
      create: {
        candidateId: candidate.id,
        startSec: nextStart,
        endSec: nextEnd,
        titleText: candidate.title,
        captionTheme: nextTheme,
        cropMode: nextCropMode,
        aspectRatio: nextRatio,
        normalizeAudio: true,
        captionSegmentsJson: [],
        renderSettingsJson: JSON.parse(
          JSON.stringify(nextRs)
        ) as Prisma.InputJsonValue,
      },
    });

    await tx.clipCandidate.update({
      where: { id: candidate.id },
      data: {
        startSec: nextStart,
        endSec: nextEnd,
        durationSec: Number((nextEnd - nextStart).toFixed(2)),
        suggestedAspectRatio: nextRatio,
        suggestedCropMode: nextCropMode,
        editPlanJson: mergeEditPlanJson(candidate.editPlanJson, {
          creativeSuggestions: nextSuggestions,
        }),
      },
    });
  });

  const refreshed = await loadSerializedCandidate(project.id, candidate.id);
  return NextResponse.json({
    suggestions: nextSuggestions,
    candidate: refreshed,
  });
}
