import { NextResponse } from "next/server";
import { getAuthProvider } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST() {
  await getAuthProvider().signOut();
  return NextResponse.json({ ok: true });
}
