import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthProvider } from "@/lib/auth";
import { AuthError } from "@/lib/auth/local-auth";
import { createServiceLogger } from "@/lib/logger";

export const runtime = "nodejs";

const log = createServiceLogger("api-auth");

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4),
});

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please enter a valid email and password." },
        { status: 400 }
      );
    }

    const user = await getAuthProvider().signInWithCredentials(
      parsed.data.email,
      parsed.data.password
    );
    log.info({ event: "auth.login", userId: user.id });
    return NextResponse.json({ user });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    log.error({
      event: "auth.login_error",
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable. Please try again." },
      { status: 503 }
    );
  }
}
