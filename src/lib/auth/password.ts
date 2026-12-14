import { randomBytes, scryptSync, timingSafeEqual } from "crypto";

const KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, KEY_LEN).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  try {
    const derived = scryptSync(password, salt, KEY_LEN);
    const original = Buffer.from(originalHex, "hex");
    if (derived.length !== original.length) return false;
    return timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}
