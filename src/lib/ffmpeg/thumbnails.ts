import fsp from "fs/promises";
import path from "path";
import { resolveFfmpegPath, runSpawnedProcess } from "./binaries";

export async function extractVideoThumbnail(
  videoPath: string,
  timestampSec: number,
  outputPath: string,
  options?: { signal?: AbortSignal; jobId?: string }
): Promise<void> {
  const safeTs = Math.max(0, Number.isFinite(timestampSec) ? timestampSec : 0);
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });

  const ffmpegBin = resolveFfmpegPath();
  const result = await runSpawnedProcess(
    ffmpegBin,
    [
      "-y",
      "-ss",
      safeTs.toFixed(2),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      "scale=640:-2",
      "-q:v",
      "4",
      outputPath,
    ],
    {
      timeoutMs: 30_000,
      signal: options?.signal,
      jobId: options?.jobId,
      label: "ffmpeg-thumbnail",
    }
  );

  if (result.code !== 0) {
    throw new Error(
      `FFmpeg thumbnail extraction failed (exit ${result.code}): ${result.stderr.slice(-300)}`
    );
  }

  const stat = await fsp.stat(outputPath);
  if (stat.size <= 0) {
    throw new Error("Extracted thumbnail file was empty.");
  }
}
