"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  Clapperboard,
  FolderPlus,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import type { AgentRuntimeSummary } from "@/lib/agents/types";
import type { SessionUser } from "@/lib/auth/types";
import { cn } from "@/lib/format";
import { useTheme } from "./ThemeProvider";

interface AppHeaderProps {
  user: SessionUser | null;
}

interface HealthSummary {
  status: string;
  workerAlive: boolean;
  transcriptProvider: string;
  aiProvider: string;
  agentRuntime?: AgentRuntimeSummary;
}

export function AppHeader({ user }: AppHeaderProps) {
  const { theme, toggleTheme } = useTheme();
  const pathname = usePathname();
  const [health, setHealth] = useState<HealthSummary | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const data = (await res.json()) as HealthSummary;
        if (active) setHealth(data);
      } catch {
        // Ignore transient health polling error
      }
    };
    void load();
    const id = setInterval(load, 20_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [user]);

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0B0E14]/90">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm shadow-indigo-600/30">
              <Clapperboard className="h-4 w-4" />
            </span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-base font-bold">ClipForge</span>
              <span className="hidden rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-500 sm:inline">
                AI Studio
              </span>
            </div>
          </Link>

          {user && (
            <nav className="hidden items-center gap-1 sm:flex">
              <Link
                href="/"
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  pathname === "/"
                    ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                )}
              >
                Studio Dashboard
              </Link>
              <Link
                href="/projects/new"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  pathname === "/projects/new"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                )}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                New Project
              </Link>
              <Link
                href="/settings"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  pathname === "/settings"
                    ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                )}
              >
                <Settings className="h-3.5 w-3.5" />
                Settings
              </Link>
            </nav>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {user && health && (
            <div
              className="hidden items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 md:flex"
              title={`ASR: ${health.transcriptProvider} | Agents: ${health.agentRuntime?.activeProviderLabel ?? health.aiProvider}`}
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  health.workerAlive ? "bg-emerald-500" : "bg-amber-500"
                )}
              />
              <Activity className="h-3.5 w-3.5 opacity-70" />
              <span>{health.workerAlive ? "Worker ready" : "Worker offline"}</span>
              {health.agentRuntime && (
                <>
                  <span className="opacity-40">·</span>
                  <Bot className="h-3.5 w-3.5 text-indigo-400" />
                  <span className="max-w-[170px] truncate">
                    {health.agentRuntime.activeProviderId}
                  </span>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </button>

          {user && (
            <div className="hidden items-center gap-2 border-l border-slate-200 pl-2.5 dark:border-slate-800 sm:flex">
              <div className="text-right">
                <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                  {user.name}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Local Studio
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {user && (
        <nav
          aria-label="Mobile navigation"
          className="flex items-center gap-1 border-t border-slate-200/80 px-4 py-2 dark:border-slate-800/80 sm:hidden"
        >
          <Link
            href="/"
            className={cn(
              "flex-1 rounded-md px-3 py-1.5 text-center text-xs font-medium transition-colors",
              pathname === "/"
                ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            )}
          >
            Studio Dashboard
          </Link>
          <Link
            href="/projects/new"
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              pathname === "/projects/new"
                ? "bg-indigo-600 text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            )}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New Project
          </Link>
          <Link
            href="/settings"
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              pathname === "/settings"
                ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            )}
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </Link>
        </nav>
      )}
    </header>
  );
}
