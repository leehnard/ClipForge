import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { getRuntimeSettings } from "@/lib/settings/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ollamaCheckSchema = z
  .object({
    baseUrl: z
      .string()
      .trim()
      .url()
      .refine(
        (v) => v.startsWith("http://") || v.startsWith("https://"),
        "Ollama base URL must start with http:// or https://"
      )
      .optional(),
  })
  .strict();

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = ollamaCheckSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid Ollama URL." },
      { status: 400 }
    );
  }

  const settings = await getRuntimeSettings();
  const baseUrl = (parsed.data.baseUrl ?? settings.ollamaBaseUrl).replace(
    /\/+$/,
    ""
  );

  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return NextResponse.json({
        ok: false,
        baseUrl,
        models: [] as string[],
        error: `Ollama returned HTTP ${res.status}.`,
      });
    }

    const data = (await res.json()) as {
      models?: Array<{ name?: string }>;
    };
    const models = (data.models ?? [])
      .map((m) => m.name)
      .filter((name): name is string => Boolean(name));

    return NextResponse.json({
      ok: true,
      baseUrl,
      models,
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      baseUrl,
      models: [] as string[],
      error:
        err instanceof Error
          ? `Could not connect to Ollama at ${baseUrl}: ${err.message}`
          : `Could not connect to Ollama at ${baseUrl}.`,
    });
  }
}
