import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Bot, Sparkles } from "lucide-react";
import { inspectAllAgentProviders } from "@/lib/agents/provider";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { NewProjectClient } from "@/components/NewProjectClient";

export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const agentRuntime = await inspectAllAgentProviders();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Studio Dashboard
          </Link>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            <Sparkles className="h-5 w-5 text-indigo-500" />
            New AI Editing Project
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure your target platform, editing brief, and video source. Six specialized agents will transcribe, analyze, select, caption, plan, and QC your clips.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-[#121722]">
          <Bot className="h-4 w-4 text-indigo-500" />
          <div>
            <div className="font-semibold text-slate-900 dark:text-white">
              {agentRuntime.activeProviderLabel}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Runtime mode: {agentRuntime.activeProviderId}
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
        <NewProjectClient maxUploadSizeMb={getEnv().MAX_UPLOAD_SIZE_MB} />
      </div>
    </div>
  );
}
