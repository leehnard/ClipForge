import { ensureDatabaseInitialized, prisma } from "@/lib/db";
import { resolveFfmpegPath, resolveFfprobePath } from "@/lib/ffmpeg/binaries";
import { getEncoderCapabilities } from "@/lib/ffmpeg/encoders";
import { createServiceLogger } from "@/lib/logger";
import { ensureWorkerStarted, getWorkerHost } from "@/lib/queue/worker-host";

const log = createServiceLogger("clipforge-worker");

async function main() {
  const ffmpegPath = resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath();
  log.info({
    event: "worker.starting",
    ffmpegPath,
    ffprobePath,
  });

  await ensureDatabaseInitialized();
  const host = await ensureWorkerStarted();

  void getEncoderCapabilities().catch(() => undefined);

  log.info({
    event: "worker.ready",
    queue: "sqlite",
    workerId: host.workerId,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ event: "worker.stopping", signal });
    await getWorkerHost().stop();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error({
    event: "worker.fatal",
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
