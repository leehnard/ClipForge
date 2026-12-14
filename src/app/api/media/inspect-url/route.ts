import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { inspectSourceUrl } from "@/lib/validation/source-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const inspectSchema = z.object({
  url: z.string().trim().min(4).max(1000),
});

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = inspectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Provide a valid source URL." }, { status: 400 });
  }

  const result = await inspectSourceUrl(parsed.data.url);
  return NextResponse.json(result);
}
