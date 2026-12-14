import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getEnvWarnings } from "@/lib/env";
import { resolveWhisperCliPath } from "@/lib/ffmpeg/binaries";
import { getEncoderCapabilities } from "@/lib/ffmpeg/encoders";
import { getAppPaths } from "@/lib/paths";
import { listWhisperModels } from "@/lib/providers/transcript/whisper-models";
import { getPublicRuntimeSettings } from "@/lib/settings/store";
import { SettingsClient } from "@/components/SettingsClient";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const [initialSettings, encoderCapabilities] = await Promise.all([
    getPublicRuntimeSettings(),
    getEncoderCapabilities(),
  ]);
  const paths = getAppPaths();

  return (
    <SettingsClient
      initialSettings={initialSettings}
      initialWarnings={getEnvWarnings()}
      initialEncoderCapabilities={encoderCapabilities}
      initialWhisperModels={listWhisperModels()}
      whisperBinaryAvailable={Boolean(resolveWhisperCliPath())}
      paths={{
        dataDir: paths.root,
        logsDir: paths.logsDir,
        whisperModelsDir: paths.whisperModelsDir,
        storageDir: paths.storageDir,
      }}
    />
  );
}
