"use client";

import React from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import type { AgentRuntimeSummary } from "@/lib/agents/types";
import { cn } from "@/lib/format";
import type {
  SerializedAgentTask,
  SerializedAgentWorkflowRun,
  SerializedProcessingJob,
} from "@/lib/serializers";
import { StatusBadge } from "./StatusBadge";

interface AgentActivityPanelProps {
  workflowRun: SerializedAgentWorkflowRun | null;
  tasks: SerializedAgentTask[];
  jobs: SerializedProcessingJob[];
  agentRuntime: AgentRuntimeSummary;
  isDemoData: boolean;
  hasTranscript: boolean;
  busy: boolean;
  onStartAgents: () => void;
  onCancelAgents: () => void;
  onRetryJob: (jobId: string) => void;
  hasCandidates?: boolean;
  hasRenderedOutput?: boolean;
  onSelectStudioStage?: (tab: "properties" | "captions" | "assistant" | "social" | "transcript" | "agents") => void;
}

const TWELVE_STUDIO_STAGES: Array<{
  num: number;
  label: string;
  role?: string;
  targetTab: "properties" | "captions" | "assistant" | "social" | "transcript" | "agents";
}> = [
  { num: 1, label: "Ingest & Probe", role: "PROJECT_DIRECTOR", targetTab: "transcript" },
  { num: 2, label: "Transcript Analysis", role: "VIDEO_ANALYSIS", targetTab: "transcript" },
  { num: 3, label: "Webcam & Subject Scan", role: "VIDEO_ANALYSIS", targetTab: "properties" },
  { num: 4, label: "Highlight Selection", role: "CLIP_SELECTION", targetTab: "properties" },
  { num: 5, label: "Draft Captions", role: "CAPTION", targetTab: "captions" },
  { num: 6, label: "Structured Edit Plan", role: "EDITING", targetTab: "properties" },
  { num: 7, label: "Pre-Render QC", role: "QUALITY_CONTROL", targetTab: "agents" },
  { num: 8, label: "AI Creative Review", targetTab: "assistant" },
  { num: 9, label: "Caption Studio", targetTab: "captions" },
  { num: 10, label: "Aspect & Reframe", targetTab: "properties" },
  { num: 11, label: "Social Captions", targetTab: "social" },
  { num: 12, label: "Final MP4 Render", targetTab: "properties" },
];

const DEFAULT_AGENT_SLOTS = [
  { role: "PROJECT_DIRECTOR", label: "Project Director", desc: "Plans workflow, coordinates team, manages approval gate" },
  { role: "VIDEO_ANALYSIS", label: "Video Analysis Agent", desc: "Analyzes transcript timestamps & detects highlights" },
  { role: "CLIP_SELECTION", label: "Clip Selection Agent", desc: "Ranks, deduplicates, and checks standalone context" },
  { role: "CAPTION", label: "Caption Agent", desc: "Builds timed cues, emphasis words & caption styling" },
  { role: "EDITING", label: "Editing Agent", desc: "Generates validated structured edit plans" },
  { role: "QUALITY_CONTROL", label: "Quality Control Agent", desc: "Validates pre-render bounds & post-render FFprobe metadata" },
] as const;

export function AgentActivityPanel({
  workflowRun,
  tasks,
  jobs,
  agentRuntime,
  isDemoData,
  hasTranscript,
  busy,
  onStartAgents,
  onCancelAgents,
  onRetryJob,
  hasCandidates = false,
  hasRenderedOutput = false,
  onSelectStudioStage,
}: AgentActivityPanelProps) {
  const isRunning =
    workflowRun?.status === "QUEUED" ||
    workflowRun?.status === "RUNNING" ||
    jobs.some(
      (j) =>
        (j.type === "RUN_AGENT_PIPELINE" ||
          j.type === "EXTRACT_AND_TRANSCRIBE" ||
          j.type === "IMPORT_MEDIA_URL") &&
        (j.status === "QUEUED" || j.status === "PROCESSING")
    );

  const failedJob = jobs.find((j) => j.status === "FAILED");

  return (
    <div className="space-y-4">
      {/* Workflow Header & Controls */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
              <Bot className="h-4 w-4 text-indigo-500" />
              Agent Orchestrator
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {workflowRun
                ? `${workflowRun.currentStage} · Runtime: ${workflowRun.providerName}`
                : "Ready to plan and prepare edits from your transcript."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {isRunning ? (
              <button
                type="button"
                disabled={busy}
                onClick={onCancelAgents}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
              >
                <Square className="h-3 w-3" />
                Cancel
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || isDemoData || !hasTranscript}
                onClick={onStartAgents}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                {workflowRun ? "Re-run Agents" : "Start Agents"}
              </button>
            )}
          </div>
        </div>

        {workflowRun?.errorMessage && (
          <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{workflowRun.errorMessage}</span>
          </div>
        )}

        {failedJob && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-300">
            <span className="truncate">
              Job failed: {failedJob.errorMessage ?? failedJob.stageLabel}
            </span>
            <button
              type="button"
              onClick={() => onRetryJob(failedJob.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-600 px-2 py-1 font-semibold text-white hover:bg-rose-500"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          </div>
        )}
      </div>

      {/* 12-Stage Revisitable Creative Studio Workflow */}
      <div
        data-testid="studio-workflow-stages"
        className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/50"
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            12-Stage Creative Workflow
          </span>
          <span className="text-[10px] text-slate-400">Click stage to revisit</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {TWELVE_STUDIO_STAGES.map((st) => {
            const matchedTask = st.role
              ? tasks.find((t) => t.agentRole === st.role)
              : null;
            const completed =
              st.num === 1
                ? hasTranscript || hasCandidates
                : st.num <= 7
                  ? matchedTask?.status === "COMPLETED" ||
                    matchedTask?.status === "WAITING_FOR_APPROVAL" ||
                    hasCandidates
                  : st.num === 12
                    ? hasRenderedOutput
                    : hasCandidates;
            return (
              <button
                key={st.num}
                type="button"
                onClick={() => onSelectStudioStage?.(st.targetTab)}
                className={cn(
                  "flex items-center gap-1.5 rounded border px-2 py-1 text-left text-[10px] transition-colors",
                  completed
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200 hover:bg-emerald-500/20"
                    : "border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400 hover:text-white"
                )}
              >
                <span className="font-mono font-bold">{st.num}.</span>
                <span className="truncate">{st.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 6 Specialized Agents */}
      <div className="space-y-2.5">
        {DEFAULT_AGENT_SLOTS.map((slot) => {
          const task = tasks.find((t) => t.agentRole === slot.role) ?? null;
          const uiLabel = task?.uiStatusLabel ?? "Idle";
          const progress = task?.progress ?? 0;

          return (
            <div
              key={slot.role}
              className={cn(
                "rounded-xl border p-3 text-xs transition",
                task?.status === "WORKING"
                  ? "border-indigo-500/50 bg-indigo-500/5"
                  : task?.status === "FAILED"
                    ? "border-rose-500/40 bg-rose-500/5"
                    : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/50"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-slate-900 dark:text-white">
                  {slot.label}
                </div>
                <StatusBadge label={uiLabel} />
              </div>

              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {task?.latestActivity || task?.summary || slot.desc}
              </div>

              {task && (task.status === "WORKING" || task.progress > 0) && (
                <div className="mt-2 space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    <span>{task.providerName ?? "orchestrator"}</span>
                    <span>
                      {progress}%
                      {typeof task.durationMs === "number"
                        ? ` · ${(task.durationMs / 1000).toFixed(1)}s`
                        : ""}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={cn(
                        "h-full transition-all duration-300",
                        task.status === "FAILED"
                          ? "bg-rose-500"
                          : task.status === "COMPLETED" ||
                              task.status === "WAITING_FOR_APPROVAL"
                            ? "bg-emerald-500"
                            : "bg-indigo-500"
                      )}
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {task?.errorMessage && (
                <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-600 dark:text-rose-300">
                  {task.errorMessage}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Honest Runtime Diagnostics */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-[11px] dark:border-slate-800 dark:bg-slate-950/60">
        <div className="mb-2 flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <Cpu className="h-3.5 w-3.5 text-indigo-400" />
          Agent Runtime Backends (Live Check)
        </div>
        {agentRuntime.fallbackReason && (
          <div className="mb-2 flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span>{agentRuntime.fallbackReason}</span>
          </div>
        )}
        <div className="space-y-1.5">
          {agentRuntime.providers.map((p) => (
            <div
              key={p.id}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-200/70 bg-white/70 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900/60"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                  {p.available ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                  ) : (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-slate-400" />
                  )}
                  <span className="truncate">{p.label}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                  {p.reason}
                </div>
              </div>
              {agentRuntime.activeProviderId === p.id && (
                <span className="shrink-0 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-500">
                  ACTIVE
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
