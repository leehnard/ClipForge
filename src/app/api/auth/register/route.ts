import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthProvider } from "@/lib/auth";
import { AuthError } from "@/lib/auth/local-auth";
import { createServiceLogger } from "@/lib/logger";

export const runtime = "nodejs";

const log = createServiceLogger("api-auth");

const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters.").max(80),
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(6, "Password must be at least 6 characters.").max(128),
});

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid registration input." },
        { status: 400 }
      );
    }

    const user = await getAuthProvider().registerUser(parsed.data);
    log.info({ event: "auth.register", userId: user.id });
    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    log.error({
      event: "auth.register_error",
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable. Please try again." },
      { status: 503 }
    );
  }
}
