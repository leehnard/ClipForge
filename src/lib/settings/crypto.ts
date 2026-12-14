import crypto from "node:crypto";
import os from "node:os";
import {
  ensurePersistentSecrets,
  getAppPaths,
  registerKnownSecretLiteral,
} from "@/lib/paths";
import type { SecretProtectionMode } from "./types";

export interface SafeStorageBridge {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Promise<string> | string;
  decryptString(ciphertextBase64: string): Promise<string> | string;
}

const globalForCrypto = globalThis as unknown as {
  __clipforgeSafeStorageBridge?: SafeStorageBridge | null;
};

export function registerSafeStorageBridge(
  bridge: SafeStorageBridge | null
): void {
  globalForCrypto.__clipforgeSafeStorageBridge = bridge;
}

function getSafeStorageBridge(): SafeStorageBridge | null {
  return globalForCrypto.__clipforgeSafeStorageBridge ?? null;
}

function getSafeStorageHttpUrl(): string | null {
  const url = process.env.CLIPFORGE_SAFE_STORAGE_URL?.trim();
  return url ? url.replace(/\/+$/, "") : null;
}

export function getSecretProtectionMode(): SecretProtectionMode {
  const bridge = getSafeStorageBridge();
  if (bridge && bridge.isEncryptionAvailable()) {
    return "dpapi";
  }
  if (getSafeStorageHttpUrl()) {
    return "dpapi";
  }
  return "local";
}

function deriveLocalKey(): Buffer {
  const { configDir } = getAppPaths();
  const { storageSigningSecret } = ensurePersistentSecrets(configDir);
  const salt = `${os.hostname()}:clipforge-settings-v1`;
  return crypto.scryptSync(storageSigningSecret, salt, 32);
}

function encryptLocal(plaintext: string): string {
  const key = deriveLocalKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, ciphertext]).toString("base64");
  return `local-v1:${payload}`;
}

function decryptLocal(payloadBase64: string): string {
  try {
    const raw = Buffer.from(payloadBase64, "base64");
    if (raw.length < 28) {
      return "";
    }
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = deriveLocalKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    return "";
  }
}

async function callSafeStorageHttp(
  endpoint: "/encrypt" | "/decrypt",
  body: Record<string, string>
): Promise<Record<string, unknown> | null> {
  const baseUrl = getSafeStorageHttpUrl();
  if (!baseUrl) return null;

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const token = process.env.CLIPFORGE_DESKTOP_TOKEN?.trim();
    if (token) {
      headers["X-ClipForge-Desktop-Token"] = token;
    }

    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    if (json && typeof json === "object") {
      return json as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export async function encryptSecret(plaintext: string): Promise<string> {
  if (!plaintext) return "";
  registerKnownSecretLiteral(plaintext);

  const bridge = getSafeStorageBridge();
  if (bridge && bridge.isEncryptionAvailable()) {
    const encrypted = await bridge.encryptString(plaintext);
    if (typeof encrypted === "string" && encrypted.length > 0) {
      return `dpapi-v1:${encrypted}`;
    }
  }

  if (getSafeStorageHttpUrl()) {
    const res = await callSafeStorageHttp("/encrypt", { plaintext });
    if (res && typeof res.ciphertext === "string" && res.ciphertext.length > 0) {
      return `dpapi-v1:${res.ciphertext}`;
    }
  }

  return encryptLocal(plaintext);
}

export async function decryptSecret(envelope: string): Promise<string> {
  if (!envelope || typeof envelope !== "string") {
    return "";
  }

  let decrypted = "";

  if (envelope.startsWith("dpapi-v1:")) {
    const payload = envelope.slice("dpapi-v1:".length);
    if (!payload) return "";

    const bridge = getSafeStorageBridge();
    if (bridge && bridge.isEncryptionAvailable()) {
      try {
        const plain = await bridge.decryptString(payload);
        decrypted = typeof plain === "string" ? plain : "";
      } catch {
        decrypted = "";
      }
    } else if (getSafeStorageHttpUrl()) {
      const res = await callSafeStorageHttp("/decrypt", {
        ciphertext: payload,
      });
      if (res && typeof res.plaintext === "string") {
        decrypted = res.plaintext;
      }
    }
  } else if (envelope.startsWith("local-v1:")) {
    const payload = envelope.slice("local-v1:".length);
    if (!payload) return "";
    decrypted = decryptLocal(payload);
  }

  if (decrypted) {
    registerKnownSecretLiteral(decrypted);
  }
  return decrypted;
}

export function maskApiKey(plaintext?: string | null): string | undefined {
  if (!plaintext) return undefined;
  const trimmed = plaintext.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 2) {
    return "••••";
  }
  if (trimmed.length <= 8) {
    return `••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
