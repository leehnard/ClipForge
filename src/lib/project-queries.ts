import { prisma } from "@/lib/db";
import {
  serializeAgentTask,
  serializeAgentWorkflowRun,
  serializeClipCandidate,
  serializeProcessingJob,
  serializeProjectSummary,
  serializeRenderOutput,
  serializeSourceVideo,
  serializeTranscriptSegment,
} from "@/lib/serializers";
import { getStorageAdapter } from "@/lib/storage";

async function signOptionalKey(
  key: string | null | undefined,
  options?: {
    disposition?: "inline" | "attachment";
    downloadFilename?: string;
    requireExists?: boolean;
  }
): Promise<string | null> {
  if (!key) return null;
  const storage = getStorageAdapter();
  if (options?.requireExists) {
    try {
      const head = await storage.headObject(key);
      if (!head || head.sizeBytes <= 0) return null;
    } catch {
      return null;
    }
  }
  return storage.getSignedDownloadUrl(key, {
    expiresInSeconds: 3600,
    disposition: options?.disposition ?? "inline",
    downloadFilename: options?.downloadFilename,
  });
}

export async function loadDashboardPayload(userId: string) {
  const [projects, recentTasks, recentRenders] = await Promise.all([
    prisma.project.findMany({
      where: { userId },
      orderBy: [{ isDemoData: "asc" }, { createdAt: "desc" }],
      include: {
        sourceVideo: true,
        jobs: { orderBy: { createdAt: "desc" }, take: 3 },
        renderOutputs: { select: { status: true } },
        _count: { select: { clipCandidates: true, renderOutputs: true } },
      },
    }),
    prisma.agentTask.findMany({
      where: { project: { userId } },
      orderBy: { updatedAt: "desc" },
      take: 10,
      include: {
        project: { select: { title: true } },
      },
    }),
    prisma.renderOutput.findMany({
      where: { project: { userId }, status: "SUCCEEDED" },
      orderBy: { createdAt: "desc" },
      take: 6,
      include: {
        processingJob: { select: { progress: true } },
        candidate: { select: { title: true } },
        project: { select: { title: true } },
      },
    }),
  ]);

  const serializedProjects = await Promise.all(
    projects.map(async (p) => {
      const thumbKey = p.thumbnailKey ?? p.sourceVideo?.thumbnailKey ?? null;
      const signedThumb = await signOptionalKey(thumbKey, { requireExists: true });
      return serializeProjectSummary(p, signedThumb);
    })
  );

  const serializedRenders = await Promise.all(
    recentRenders.map(async (render) => {
      const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
        signOptionalKey(render.storageKey),
        signOptionalKey(render.storageKey, {
          disposition: "attachment",
          downloadFilename: `clipforge-${render.candidateId.slice(-6)}.mp4`,
        }),
        signOptionalKey(render.thumbnailKey, { requireExists: true }),
      ]);
      return serializeRenderOutput(render, {
        previewUrl,
        downloadUrl,
        thumbnailUrl,
      });
    })
  );

  return {
    projects: serializedProjects,
    recentAgentTasks: recentTasks.map((t) => serializeAgentTask(t)),
    recentRenders: serializedRenders,
  };
}

export async function loadProjectDetailPayload(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    include: {
      sourceVideo: true,
      jobs: { orderBy: { createdAt: "desc" }, take: 25 },
      transcriptSegments: { orderBy: { segmentIndex: "asc" } },
      clipCandidates: {
        orderBy: [{ rank: "asc" }, { score: "desc" }, { startSec: "asc" }],
        include: {
          edit: true,
          renderOutputs: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { status: true },
          },
        },
      },
      renderOutputs: {
        orderBy: { createdAt: "desc" },
        include: {
          processingJob: { select: { progress: true } },
          candidate: { select: { title: true } },
        },
      },
      agentRuns: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: {
          tasks: {
            orderBy: { createdAt: "asc" },
          },
        },
      },
      _count: { select: { clipCandidates: true, renderOutputs: true } },
    },
  });

  if (!project) return null;

  const [playbackUrl, sourceThumbUrl, projectThumbUrl] = await Promise.all([
    signOptionalKey(project.sourceVideo?.storageKey),
    signOptionalKey(project.sourceVideo?.thumbnailKey),
    signOptionalKey(project.thumbnailKey ?? project.sourceVideo?.thumbnailKey),
  ]);

  const candidates = await Promise.all(
    project.clipCandidates.map(async (cand) => {
      const thumbUrl = await signOptionalKey(cand.thumbnailKey);
      return serializeClipCandidate(cand, thumbUrl);
    })
  );

  const renders = await Promise.all(
    project.renderOutputs.map(async (render) => {
      if (render.status === "SUCCEEDED" && render.storageKey) {
        const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
          signOptionalKey(render.storageKey),
          signOptionalKey(render.storageKey, {
            disposition: "attachment",
            downloadFilename: `clipforge-${render.candidateId.slice(-6)}.mp4`,
          }),
          signOptionalKey(render.thumbnailKey),
        ]);
        return serializeRenderOutput(render, {
          previewUrl,
          downloadUrl,
          thumbnailUrl,
        });
      }
      const thumbnailUrl = await signOptionalKey(render.thumbnailKey);
      return serializeRenderOutput(render, {
        previewUrl: null,
        downloadUrl: null,
        thumbnailUrl,
      });
    })
  );

  const latestWorkflowRun = project.agentRuns[0]
    ? serializeAgentWorkflowRun(project.agentRuns[0])
    : null;

  return {
    project: serializeProjectSummary(project, projectThumbUrl),
    sourceVideo: project.sourceVideo
      ? serializeSourceVideo(project.sourceVideo, playbackUrl, sourceThumbUrl)
      : null,
    jobs: project.jobs.map(serializeProcessingJob),
    transcriptSegments: project.transcriptSegments.map(serializeTranscriptSegment),
    candidates,
    renders,
    latestWorkflowRun,
  };
}

export async function loadClipEditorPayload(
  projectId: string,
  candidateId: string,
  userId: string
) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    include: {
      sourceVideo: true,
      transcriptSegments: { orderBy: { segmentIndex: "asc" } },
      _count: { select: { clipCandidates: true, renderOutputs: true } },
    },
  });

  if (!project) return null;

  const candidate = await prisma.clipCandidate.findFirst({
    where: { id: candidateId, projectId: project.id },
    include: {
      edit: true,
      renderOutputs: {
        orderBy: { createdAt: "desc" },
        include: { processingJob: { select: { progress: true } } },
      },
    },
  });

  if (!candidate) return null;

  const [playbackUrl, sourceThumbUrl, projectThumbUrl, candidateThumbUrl] =
    await Promise.all([
      signOptionalKey(project.sourceVideo?.storageKey),
      signOptionalKey(project.sourceVideo?.thumbnailKey),
      signOptionalKey(project.thumbnailKey ?? project.sourceVideo?.thumbnailKey),
      signOptionalKey(candidate.thumbnailKey),
    ]);

  const renders = await Promise.all(
    candidate.renderOutputs.map(async (render) => {
      if (render.status === "SUCCEEDED" && render.storageKey) {
        const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
          signOptionalKey(render.storageKey),
          signOptionalKey(render.storageKey, {
            disposition: "attachment",
            downloadFilename: `clipforge-${candidate.id.slice(-6)}.mp4`,
          }),
          signOptionalKey(render.thumbnailKey),
        ]);
        return serializeRenderOutput(render, {
          previewUrl,
          downloadUrl,
          thumbnailUrl,
        });
      }
      return serializeRenderOutput(render);
    })
  );

  return {
    project: serializeProjectSummary(project, projectThumbUrl),
    sourceVideo: project.sourceVideo
      ? serializeSourceVideo(project.sourceVideo, playbackUrl, sourceThumbUrl)
      : null,
    candidate: serializeClipCandidate(candidate, candidateThumbUrl),
    transcriptSegments: project.transcriptSegments.map(serializeTranscriptSegment),
    renders,
  };
}
