export async function register(): Promise<void> {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { ensureDatabaseInitialized } = await import("@/lib/db");
    await ensureDatabaseInitialized();

    if (process.env.CLIPFORGE_DISABLE_WORKER !== "1") {
      const { ensureWorkerStarted } = await import("@/lib/queue/worker-host");
      await ensureWorkerStarted();
    }

    void import("@/lib/ffmpeg/encoders")
      .then((mod) => mod.getEncoderCapabilities())
      .catch(() => undefined);
  }
}
