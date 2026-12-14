import { NextResponse } from "next/server";
import { getAuthProvider } from "@/lib/auth";
import { AuthError } from "@/lib/auth/local-auth";
import { createServiceLogger } from "@/lib/logger";

export const runtime = "nodejs";

const log = createServiceLogger("api-auth");

export async function POST() {
  try {
    const user = await getAuthProvider().signInDemoUser();
    log.info({ event: "auth.demo_login", userId: user.id });
    return NextResponse.json({ user });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    log.error({
      event: "auth.demo_login_error",
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable. Please try again." },
      { status: 503 }
    );
  }
}
