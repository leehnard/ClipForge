import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  DESKTOP_TOKEN_COOKIE,
  DESKTOP_TOKEN_HEADER,
  getConfiguredDesktopToken,
  isDesktopTokenAuthorized,
  isPersonalDesktopMode,
} from "./desktop-guard";
import { hashPassword, verifyPassword } from "./password";
import {
  clearSessionCookie,
  readSessionFromCookies,
  setSessionCookie,
} from "./session";
import type { AuthProvider, SessionUser } from "./types";

export const DEMO_CREATOR_EMAIL = "demo@clipforge.local";
export const DEMO_CREATOR_PASSWORD = "clipforge-demo";

/** Typed authentication error safe to surface to HTTP clients. */
export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "AuthError";
  }
}

function toSessionUser(user: {
  id: string;
  email: string;
  name: string;
  role: string;
  isDemo: boolean;
}): SessionUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isDemo: user.isDemo,
  };
}

async function checkRequestDesktopToken(): Promise<boolean> {
  const expected = getConfiguredDesktopToken();
  if (!expected) {
    return true;
  }

  try {
    const [hdrs, cookieStore] = await Promise.all([headers(), cookies()]);
    const headerVal = hdrs.get(DESKTOP_TOKEN_HEADER);
    const cookieVal = cookieStore.get(DESKTOP_TOKEN_COOKIE)?.value;
    return isDesktopTokenAuthorized(headerVal, cookieVal, expected);
  } catch {
    // Called outside of a Next.js HTTP request context (e.g. direct unit tests)
    return true;
  }
}

export async function ensurePersonalCreatorUser(): Promise<SessionUser> {
  const existing = await prisma.user.findUnique({
    where: { email: DEMO_CREATOR_EMAIL },
    select: { id: true, email: true, name: true, role: true, isDemo: true },
  });
  if (existing) {
    return toSessionUser(existing);
  }

  try {
    const created = await prisma.user.create({
      data: {
        email: DEMO_CREATOR_EMAIL,
        name: "Local Creator",
        passwordHash: hashPassword(DEMO_CREATOR_PASSWORD),
        role: "CREATOR",
        isDemo: false,
      },
      select: { id: true, email: true, name: true, role: true, isDemo: true },
    });
    return toSessionUser(created);
  } catch {
    const raced = await prisma.user.findUniqueOrThrow({
      where: { email: DEMO_CREATOR_EMAIL },
      select: { id: true, email: true, name: true, role: true, isDemo: true },
    });
    return toSessionUser(raced);
  }
}

export class LocalAuthProvider implements AuthProvider {
  async getCurrentUser(): Promise<SessionUser | null> {
    const desktopAuthorized = await checkRequestDesktopToken();
    if (!desktopAuthorized) {
      return null;
    }

    try {
      const payload = await readSessionFromCookies();
      if (payload) {
        const user = await prisma.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true, name: true, role: true, isDemo: true },
        });
        if (user) {
          return toSessionUser(user);
        }
      }
    } catch {
      // Outside Next.js request cookie store
    }

    if (isPersonalDesktopMode()) {
      return ensurePersonalCreatorUser();
    }

    return null;
  }

  async signInWithCredentials(email: string, password: string): Promise<SessionUser> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new AuthError("Invalid email or password.", 401);
    }
    await setSessionCookie(user.id, user.email);
    return toSessionUser(user);
  }

  async registerUser(input: {
    email: string;
    name: string;
    password: string;
  }): Promise<SessionUser> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      throw new AuthError("An account with that email already exists.", 409);
    }
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        name: input.name.trim(),
        passwordHash: hashPassword(input.password),
        role: "CREATOR",
        isDemo: false,
      },
    });
    await setSessionCookie(user.id, user.email);
    return toSessionUser(user);
  }

  async signInDemoUser(): Promise<SessionUser> {
    if (!getEnv().ENABLE_DEMO_AUTH) {
      throw new AuthError("Demo authentication is disabled in this environment.", 403);
    }
    const user = await ensurePersonalCreatorUser();
    await setSessionCookie(user.id, user.email);
    return user;
  }

  async signOut(): Promise<void> {
    await clearSessionCookie();
  }
}
