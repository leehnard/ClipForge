import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { getEnv, resetEnvCache } from "@/lib/env";
import {
  configureLoggerForTests,
  logger,
  redactLogValue,
  resetLoggerConfigForTests,
} from "@/lib/logger";
import {
  ensurePersistentSecrets,
  getAppPaths,
  isDesktopMode,
  isPlaceholderOrWeakSecret,
  resetPathsCacheForTests,
  resolveDataDir,
} from "@/lib/paths";
import {
  decryptSecret,
  getDecryptedApiKeys,
  getDefaultRuntimeSettings,
  getPublicRuntimeSettings,
  getRuntimeSettings,
  maskApiKey,
  registerSafeStorageBridge,
  updateRuntimeSettings,
} from "@/lib/settings";

describe("paths, persistent DPAPI/local settings, and rotating redacting logger", () => {
  const tempRoot = path.join(os.tmpdir(), `clipforge-m1-psl-${Date.now()}`);
  const trackedKeys = [
    "CLIPFORGE_DATA_DIR",
    "CLIPFORGE_DESKTOP",
    "APPDATA",
    "XDG_CONFIG_HOME",
    "AUTH_SECRET",
    "STORAGE_SIGNING_SECRET",
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "CLIPFORGE_SAFE_STORAGE_URL",
  ] as const;

  const originalEnv: Record<string, string | undefined> = {};
  for (const k of trackedKeys) {
    originalEnv[k] = process.env[k];
  }

  function restoreEnv(): void {
    for (const k of trackedKeys) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
    registerSafeStorageBridge(null);
    resetLoggerConfigForTests();
    resetEnvCache();
    resetPathsCacheForTests();
  }

  beforeEach(async () => {
    await fsp.mkdir(tempRoot, { recursive: true });
    restoreEnv();
  });

  after(async () => {
    restoreEnv();
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it("resolves data dirs for override, desktop mode, and dev mode and creates subdirectories", () => {
    const customDir = path.join(tempRoot, "custom-data");
    process.env.CLIPFORGE_DATA_DIR = customDir;
    const paths = getAppPaths();

    assert.equal(paths.root, path.resolve(customDir));
    assert.equal(paths.dbFile, path.join(path.resolve(customDir), "db", "clipforge.db"));
    assert.equal(paths.logFile, path.join(path.resolve(customDir), "logs", "clipforge.log"));
    assert.equal(fs.existsSync(paths.dbDir), true);
    assert.equal(fs.existsSync(paths.storageDir), true);
    assert.equal(fs.existsSync(paths.whisperModelsDir), true);
    assert.equal(fs.existsSync(paths.configDir), true);
    assert.equal(fs.existsSync(paths.logsDir), true);

    delete process.env.CLIPFORGE_DATA_DIR;
    process.env.CLIPFORGE_DESKTOP = "1";
    const fakeAppData = path.join(tempRoot, "appdata-roaming");
    process.env.APPDATA = fakeAppData;
    process.env.XDG_CONFIG_HOME = fakeAppData;
    assert.equal(isDesktopMode(), true);
    assert.equal(resolveDataDir(), path.join(fakeAppData, "ClipForge"));

    delete process.env.CLIPFORGE_DESKTOP;
    if (!process.versions.electron) {
      assert.equal(isDesktopMode(), false);
      assert.equal(resolveDataDir(), path.resolve(process.cwd(), ".clipforge-data"));
    }
  });

  it("auto-generates persistent 32-byte hex secrets, detects placeholders, and falls back gracefully on unwritable configDir", async () => {
    assert.equal(isPlaceholderOrWeakSecret(undefined), true);
    assert.equal(isPlaceholderOrWeakSecret("short"), true);
    assert.equal(
      isPlaceholderOrWeakSecret("replace-with-local-dev-auth-secret-32chars"),
      true
    );
    assert.equal(
      isPlaceholderOrWeakSecret("a".repeat(32)),
      false
    );

    const configDir = path.join(tempRoot, "secrets-config");
    const first = ensurePersistentSecrets(configDir);
    assert.equal(first.persisted, true);
    assert.match(first.authSecret, /^[0-9a-f]{64}$/);
    assert.match(first.storageSigningSecret, /^[0-9a-f]{64}$/);
    assert.notEqual(first.authSecret, first.storageSigningSecret);

    const second = ensurePersistentSecrets(configDir);
    assert.equal(second.persisted, true);
    assert.equal(second.authSecret, first.authSecret);
    assert.equal(second.storageSigningSecret, first.storageSigningSecret);

    // Passing a child path under a regular file forces mkdirSync/writeFileSync to fail
    const blockingFile = path.join(tempRoot, "not-a-directory");
    await fsp.writeFile(blockingFile, "lock", "utf8");
    const unwritableConfigDir = path.join(blockingFile, "config");

    const ephemeral1 = ensurePersistentSecrets(unwritableConfigDir);
    assert.equal(ephemeral1.persisted, false);
    assert.ok(ephemeral1.warning);
    assert.match(ephemeral1.authSecret, /^[0-9a-f]{64}$/);
    assert.match(ephemeral1.storageSigningSecret, /^[0-9a-f]{64}$/);

    const ephemeral2 = ensurePersistentSecrets(unwritableConfigDir);
    assert.equal(ephemeral2.authSecret, ephemeral1.authSecret);
    assert.equal(ephemeral2.storageSigningSecret, ephemeral1.storageSigningSecret);
  });

  it("persists settings, encrypts API keys locally and via DPAPI bridge, masks public output, and recovers from corrupt JSON", async () => {
    const dataDir = path.join(tempRoot, "settings-data");
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    process.env.GEMINI_API_KEY = "";
    process.env.OPENAI_API_KEY = "";
    resetEnvCache();

    const defaults = getDefaultRuntimeSettings();
    assert.equal(defaults.transcriptProvider, "whisper-local");
    assert.equal(defaults.whisperModel, "base");
    assert.equal(defaults.videoEncoder, "auto");

    const updated = await updateRuntimeSettings({
      transcriptProvider: "openai",
      whisperModel: "small",
      videoEncoder: "h264_nvenc",
      geminiApiKey: "AIzaSyExampleKey1234567890ABCD",
      openaiApiKey: "sk-testOpenAiKey9876543210WXYZ",
    });

    assert.equal(updated.transcriptProvider, "openai");
    assert.equal(updated.whisperModel, "small");
    assert.equal(updated.videoEncoder, "h264_nvenc");
    assert.ok(updated.encryptedSecrets.geminiApiKey?.startsWith("local-v1:"));
    assert.ok(updated.encryptedSecrets.openaiApiKey?.startsWith("local-v1:"));

    const rawSettingsText = await fsp.readFile(getAppPaths().settingsFile, "utf8");
    assert.equal(rawSettingsText.includes("AIzaSyExampleKey1234567890ABCD"), false);
    assert.equal(rawSettingsText.includes("sk-testOpenAiKey9876543210WXYZ"), false);

    const pub = await getPublicRuntimeSettings();
    assert.equal(pub.secretProtectionMode, "local");
    assert.equal(pub.hasGeminiApiKey, true);
    assert.equal(pub.geminiApiKeyMasked, "AIza••••ABCD");
    assert.equal(pub.hasOpenaiApiKey, true);
    assert.equal(pub.openaiApiKeyMasked, "sk-t••••WXYZ");
    assert.equal(maskApiKey("short1"), "••••t1");
    assert.equal(maskApiKey(""), undefined);

    const decrypted = await getDecryptedApiKeys();
    assert.equal(decrypted.geminiApiKey, "AIzaSyExampleKey1234567890ABCD");
    assert.equal(decrypted.openaiApiKey, "sk-testOpenAiKey9876543210WXYZ");

    // Deleting geminiApiKey preserves openaiApiKey
    await updateRuntimeSettings({ geminiApiKey: null });
    const afterDelete = await getPublicRuntimeSettings();
    assert.equal(afterDelete.hasGeminiApiKey, false);
    assert.equal(afterDelete.geminiApiKeyMasked, undefined);
    assert.equal(afterDelete.hasOpenaiApiKey, true);

    // Mock Electron safeStorage DPAPI bridge
    registerSafeStorageBridge({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`dpapi:${plain}`, "utf8").toString("base64"),
      decryptString: (b64) => {
        const decoded = Buffer.from(b64, "base64").toString("utf8");
        if (!decoded.startsWith("dpapi:")) throw new Error("Invalid DPAPI blob");
        return decoded.slice("dpapi:".length);
      },
    });

    const dpapiSaved = await updateRuntimeSettings({
      geminiApiKey: "AIzaDpapiSecret999988887777",
    });
    assert.ok(dpapiSaved.encryptedSecrets.geminiApiKey?.startsWith("dpapi-v1:"));
    assert.equal((await getPublicRuntimeSettings()).secretProtectionMode, "dpapi");
    assert.equal(
      (await getDecryptedApiKeys()).geminiApiKey,
      "AIzaDpapiSecret999988887777"
    );

    // Unregistering DPAPI bridge must degrade gracefully without throwing
    registerSafeStorageBridge(null);
    assert.equal(
      await decryptSecret(dpapiSaved.encryptedSecrets.geminiApiKey!),
      ""
    );
    const withoutBridge = await getPublicRuntimeSettings();
    assert.equal(withoutBridge.hasGeminiApiKey, false);

    // Corrupt settings.json recovers cleanly without throwing
    await fsp.writeFile(getAppPaths().settingsFile, "{corrupt json", "utf8");
    const recovered = await getRuntimeSettings();
    assert.equal(recovered.transcriptProvider, "whisper-local");

    await fsp.writeFile(
      getAppPaths().settingsFile,
      JSON.stringify({
        transcriptProvider: "invalid-provider",
        whisperModel: "small",
        videoEncoder: "bogus",
      }),
      "utf8"
    );
    const partialRecover = await getRuntimeSettings();
    assert.equal(partialRecover.transcriptProvider, "whisper-local");
    assert.equal(partialRecover.whisperModel, "small");
    assert.equal(partialRecover.videoEncoder, "auto");
  });

  it("writes rotating JSON logs and redacts secrets while preserving non-secret keys", async () => {
    const dataDir = path.join(tempRoot, "logger-data");
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    process.env.GEMINI_API_KEY = "my-super-secret-env-literal-999";
    resetEnvCache();

    const redacted = redactLogValue({
      storageKey: "projects/123/source/video.mp4",
      idempotencyKey: "render:123:456",
      sidecarSubtitleKey: "projects/123/sub.srt",
      thumbnailKey: "projects/123/thumb.jpg",
      extractedAudioKey: "projects/123/audio.wav",
      geminiApiKey: "AIzaSySecret12345678901234567890",
      password: "super-password",
      authHeader: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      url: "https://admin:topsecret@example.com/hook?api_key=abc12345&ok=1",
      rawEnvLeak: "leaked my-super-secret-env-literal-999 here",
      rawSkLeak: "token sk-proj-abcdef123456789012345678",
      rawAqLeak: "token AQ.Ab8RN6JdVNSjeEySuJ0kKJ3X7rkPmv",
    }) as Record<string, unknown>;

    assert.equal(redacted.storageKey, "projects/123/source/video.mp4");
    assert.equal(redacted.idempotencyKey, "render:123:456");
    assert.equal(redacted.sidecarSubtitleKey, "projects/123/sub.srt");
    assert.equal(redacted.thumbnailKey, "projects/123/thumb.jpg");
    assert.equal(redacted.extractedAudioKey, "projects/123/audio.wav");
    assert.equal(redacted.geminiApiKey, "[REDACTED]");
    assert.equal(redacted.password, "[REDACTED]");
    assert.equal(redacted.authHeader, "Bearer [REDACTED]");
    assert.equal(
      redacted.url,
      "https://admin:[REDACTED]@example.com/hook?api_key=[REDACTED]&ok=1"
    );
    assert.equal(redacted.rawEnvLeak, "leaked [REDACTED] here");
    assert.equal(redacted.rawSkLeak, "token [REDACTED]");
    assert.equal(redacted.rawAqLeak, "token [REDACTED]");

    configureLoggerForTests({ maxBytes: 280, maxBackups: 2, disableFile: false });
    for (let i = 0; i < 8; i++) {
      logger.info({
        event: "test.rotation",
        iteration: i,
        storageKey: `projects/p1/file-${i}.mp4`,
        token: "secret-should-not-appear",
      });
    }

    const { logFile } = getAppPaths();
    assert.equal(fs.existsSync(logFile), true);
    assert.equal(fs.existsSync(`${logFile}.1`), true);
    assert.equal(fs.existsSync(`${logFile}.2`), true);
    assert.equal(fs.existsSync(`${logFile}.3`), false);

    const content = await fsp.readFile(logFile, "utf8");
    assert.equal(content.includes("secret-should-not-appear"), false);
    assert.ok(content.includes("projects/p1/file-"));
  });

  it("handles sibling vs circular refs, AQ. tokens with +/=, auto-generated secret literals, and concurrent updateRuntimeSettings", async () => {
    const dataDir = path.join(tempRoot, "remediation-data");
    process.env.CLIPFORGE_DATA_DIR = dataDir;
    process.env.AUTH_SECRET = "";
    process.env.STORAGE_SIGNING_SECRET = "";
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    resetEnvCache();
    resetPathsCacheForTests();

    // 1. Sibling shared objects & arrays must NOT be marked [Circular], while true cycles MUST
    const sharedChild = { label: "ok", authHeader: "Bearer token_123456789" };
    const sharedArr = ["item1", "AQ.Abc+Def/Ghi=1234567890"];
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic.self = cyclic;

    const redactedGraph = redactLogValue({
      a: sharedChild,
      b: sharedChild,
      arr1: sharedArr,
      arr2: sharedArr,
      cyclic,
    }) as {
      a: { label: string; authHeader: string };
      b: { label: string; authHeader: string };
      arr1: string[];
      arr2: string[];
      cyclic: { name: string; self: string };
    };

    assert.deepEqual(redactedGraph.a, {
      label: "ok",
      authHeader: "Bearer [REDACTED]",
    });
    assert.deepEqual(redactedGraph.b, {
      label: "ok",
      authHeader: "Bearer [REDACTED]",
    });
    assert.deepEqual(redactedGraph.arr1, ["item1", "[REDACTED]"]);
    assert.deepEqual(redactedGraph.arr2, ["item1", "[REDACTED]"]);
    assert.equal(redactedGraph.cyclic.name, "root");
    assert.equal(redactedGraph.cyclic.self, "[Circular]");

    // 2. AQ. tokens containing +, /, and trailing = are fully redacted
    assert.equal(redactLogValue("AQ.Abc+Def/Ghi=1234567890"), "[REDACTED]");
    assert.equal(
      redactLogValue("prefix AQ.AbcDefGhi12345678== suffix"),
      "prefix [REDACTED] suffix"
    );

    // 3. Auto-generated persistent secrets (not in process.env) are scrubbed automatically
    const env = getEnv();
    assert.match(env.AUTH_SECRET, /^[0-9a-f]{64}$/);
    assert.match(env.STORAGE_SIGNING_SECRET, /^[0-9a-f]{64}$/);
    assert.equal(
      redactLogValue(`a=${env.AUTH_SECRET} s=${env.STORAGE_SIGNING_SECRET}`),
      "a=[REDACTED] s=[REDACTED]"
    );

    configureLoggerForTests({ maxBytes: 1024 * 1024, maxBackups: 1, disableFile: false });
    logger.info({
      event: "test.auto_secret_scrub",
      detail: `auth=${env.AUTH_SECRET} storage=${env.STORAGE_SIGNING_SECRET}`,
    });
    const logContent = await fsp.readFile(getAppPaths().logFile, "utf8");
    assert.equal(logContent.includes(env.AUTH_SECRET), false);
    assert.equal(logContent.includes(env.STORAGE_SIGNING_SECRET), false);

    // 4. Concurrent updateRuntimeSettings calls serialize cleanly without clobbering fields
    await Promise.all([
      updateRuntimeSettings({ whisperModel: "small" }),
      updateRuntimeSettings({ videoEncoder: "libx264" }),
      updateRuntimeSettings({ ollamaModel: "qwen3:8b" }),
      updateRuntimeSettings({ geminiApiKey: "AIzaConcurrentKey1234567890" }),
    ]);

    const finalSettings = await getRuntimeSettings();
    assert.equal(finalSettings.whisperModel, "small");
    assert.equal(finalSettings.videoEncoder, "libx264");
    assert.equal(finalSettings.ollamaModel, "qwen3:8b");
    const keys = await getDecryptedApiKeys();
    assert.equal(keys.geminiApiKey, "AIzaConcurrentKey1234567890");
    assert.equal(
      redactLogValue("leaked AIzaConcurrentKey1234567890 here"),
      "leaked [REDACTED] here"
    );
  });
});
