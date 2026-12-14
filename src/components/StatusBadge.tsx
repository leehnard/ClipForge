import React from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Clock,
  Film,
  Loader2,
  PauseCircle,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import { cn } from "@/lib/format";
import type { UiStatusLabel } from "@/lib/serializers";

interface StatusBadgeProps {
  label: UiStatusLabel | string;
  className?: string;
}

const STATUS_STYLE_MAP: Record<
  string,
  { bg: string; icon: React.ComponentType<{ className?: string }>; spin?: boolean }
> = {
  Idle: {
    bg: "bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30",
    icon: Clock,
  },
  Queued: {
    bg: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
    icon: Clock,
  },
  Uploading: {
    bg: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
    icon: UploadCloud,
  },
  Transcribing: {
    bg: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    icon: Loader2,
    spin: true,
  },
  Planning: {
    bg: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
    icon: Bot,
    spin: true,
  },
  Working: {
    bg: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    icon: Loader2,
    spin: true,
  },
  "Finding highlights": {
    bg: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
    icon: Sparkles,
    spin: true,
  },
  "Ready for review": {
    bg: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30",
    icon: CheckCircle2,
  },
  "Waiting for approval": {
    bg: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30",
    icon: PauseCircle,
  },
  Rendering: {
    bg: "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/30",
    icon: Film,
    spin: true,
  },
  Complete: {
    bg: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    icon: CheckCircle2,
  },
  Completed: {
    bg: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    icon: CheckCircle2,
  },
  Failed: {
    bg: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
    icon: AlertCircle,
  },
  Cancelled: {
    bg: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
    icon: Clock,
  },
};

export function StatusBadge({ label, className }: StatusBadgeProps) {
  const style = STATUS_STYLE_MAP[label] ?? {
    bg: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
    icon: Clock,
  };
  const Icon = style.icon;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-tight",
        style.bg,
        className
      )}
    >
      <Icon className={cn("h-3.5 w-3.5", style.spin && "animate-spin")} />
      <span>{label}</span>
    </span>
  );
}
