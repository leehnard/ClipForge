import { NextResponse } from "next/server";
import { inspectAllAgentProviders } from "@/lib/agents/provider";
import { prisma } from "@/lib/db";
import { getEnv, getEnvWarnings } from "@/lib/env";
import { getCachedEncoderCapabilities } from "@/lib/ffmpeg/encoders";
import { getAppPaths } from "@/lib/paths";
import { getTranscriptRuntimeStatusAsync } from "@/lib/providers/transcript/status";
import { ensureWorkerStarted, isWorkerAlive } from "@/lib/queue/worker-host";
import { getRuntimeSettings } from "@/lib/settings/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const env = getEnv();
  const warnings = getEnvWarnings();
  const paths = getAppPaths();

  let dbHealthy = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbHealthy = true;
  } catch {
    dbHealthy = false;
  }

  if (dbHealthy && process.env.CLIPFORGE_DISABLE_WORKER !== "1") {
    try {
      await ensureWorkerStarted();
    } catch {
      // Worker start failure will be reflected by workerAlive: false
    }
  }

  const workerAlive =
    dbHealthy && process.env.CLIPFORGE_DISABLE_WORKER !== "1"
      ? isWorkerAlive()
      : false;

  const [agentRuntime, settings, transcriptRuntime] = await Promise.all([
    inspectAllAgentProviders(),
    getRuntimeSettings(),
    getTranscriptRuntimeStatusAsync(),
  ]);
  const healthy = dbHealthy && workerAlive;

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      db: dbHealthy ? "connected" : "unavailable",
      queue: dbHealthy ? "sqlite" : "unavailable",
      workerAlive,
      encoderCapabilities: getCachedEncoderCapabilities(),
      dataDir: paths.root,
      warnings,
      storageDriver: env.STORAGE_DRIVER,
      transcriptProvider: settings.transcriptProvider,
      transcriptRuntime,
      aiProvider: env.AI_ANALYSIS_PROVIDER,
      maxUploadSizeMb: env.MAX_UPLOAD_SIZE_MB,
      maxVideoDurationSec: env.MAX_VIDEO_DURATION_SEC,
      agentRuntime,
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 }
  );
}
