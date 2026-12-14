import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { handleLocalPathImport } from "@/lib/storage/local-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const { id } = await context.params;
  return handleLocalPathImport({
    req,
    projectId: id,
    userId: user.id,
  });
}
