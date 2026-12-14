export const DESKTOP_TOKEN_HEADER = "x-clipforge-desktop-token";
export const DESKTOP_TOKEN_COOKIE = "clipforge_desktop_token";

export function getConfiguredDesktopToken(): string {
  return process.env.CLIPFORGE_DESKTOP_TOKEN?.trim() || "";
}

export function isPersonalDesktopMode(): boolean {
  return process.env.CLIPFORGE_REQUIRE_LOGIN !== "1";
}

/**
 * Constant-time UTF-8 string comparison safe for both Node and Edge middleware.
 */
export function constantTimeTokenEqual(
  candidate: string | null | undefined,
  expected: string
): boolean {
  if (!expected || typeof candidate !== "string") {
    return false;
  }
  const trimmed = candidate.trim();
  if (trimmed.length !== expected.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= trimmed.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function isDesktopTokenAuthorized(
  headerValue: string | null | undefined,
  cookieValue: string | null | undefined,
  expectedToken = getConfiguredDesktopToken()
): boolean {
  if (!expectedToken) {
    return true;
  }
  return (
    constantTimeTokenEqual(headerValue, expectedToken) ||
    constantTimeTokenEqual(cookieValue, expectedToken)
  );
}
