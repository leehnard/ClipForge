import { LocalAuthProvider } from "./local-auth";
import type { AuthProvider, SessionUser } from "./types";

const authProvider: AuthProvider = new LocalAuthProvider();

export function getAuthProvider(): AuthProvider {
  return authProvider;
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  return authProvider.getCurrentUser();
}

export async function requireUser(): Promise<SessionUser> {
  const user = await authProvider.getCurrentUser();
  if (!user) {
    throw new Error("UNAUTHORIZED");
  }
  return user;
}

export type { AuthProvider, SessionUser };
