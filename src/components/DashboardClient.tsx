"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Bot,
  Clock,
  Download,
  Edit3,
  Film,
  FolderPlus,
  Info,
  Play,
  Scissors,
  Sparkles,
  Trash2,
  Video,
} from "lucide-react";
import type { AgentRuntimeSummary } from "@/lib/agents/types";
import { formatBytes, formatDurationCompact } from "@/lib/format";
import type {
  SerializedAgentTask,
  SerializedProjectSummary,
  SerializedRenderOutput,
} from "@/lib/serializers";
import { CreateProjectModal } from "./CreateProjectModal";
import { StatusBadge } from "./StatusBadge";

interface DashboardClientProps {
  initialProjects: SerializedProjectSummary[];
  initialRecentTasks: SerializedAgentTask[];
  initialRecentRenders: SerializedRenderOutput[];
  agentRuntime: AgentRuntimeSummary;
  maxUploadSizeMb: number;
}

export function DashboardClient({
  initialProjects,
  initialRecentTasks,
  initialRecentRenders,
  agentRuntime,
  maxUploadSizeMb,
}: DashboardClientProps) {
  const router = useRouter();
  const [projects, setProjects] = useState<SerializedProjectSummary[]>(initialProjects);
  const [recentTasks, setRecentTasks] = useState<SerializedAgentTask[]>(initialRecentTasks);
  const [recentRenders, setRecentRenders] = useState<SerializedRenderOutput[]>(initialRecentRenders);
  const [modalOpen, setModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameProjectDraft, setRenameProjectDraft] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasActiveJobs = projects.some(
    (p) =>
      p.status === "UPLOADING" ||
      p.status === "TRANSCRIBING" ||
      p.status === "PLANNING" ||
      p.status === "ANALYZING" ||
      p.status === "RENDERING"
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(async () => {
      try {
        const res = await fetch("/api/projects", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as {
            projects: SerializedProjectSummary[];
            recentAgentTasks?: SerializedAgentTask[];
            recentRenders?: SerializedRenderOutput[];
          };
          setProjects(data.projects);
          if (data.recentAgentTasks) setRecentTasks(data.recentAgentTasks);
          if (data.recentRenders) setRecentRenders(data.recentRenders);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 3000);
    return () => clearInterval(id);
  }, [hasActiveJobs]);

  const handleDelete = async (project: SerializedProjectSummary) => {
    if (!window.confirm(`Delete "${project.title}" and all derived files?`)) {
      return;
    }
    setDeletingId(project.id);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? "Failed to delete project.");
      }
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleRenameProject = async (projectId: string) => {
    const trimmed = renameProjectDraft.trim();
    if (trimmed.length < 2) {
      setError("Project title must be at least 2 characters.");
      return;
    }
    setSavingRename(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      const data = (await res.json()) as {
        project?: SerializedProjectSummary;
        error?: string;
      };
      if (!res.ok || !data.project) {
        throw new Error(data.error ?? "Failed to rename project.");
      }
      setProjects((prev) =>
        prev.map((p) => (p.id === projectId ? data.project! : p))
      );
      setRenamingProjectId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rename failed.");
    } finally {
      setSavingRename(false);
    }
  };

  const totalClips = projects.reduce((sum, p) => sum + p.candidateCount, 0);
  const totalCompletedRenders = projects.reduce(
    (sum, p) => sum + p.completedRenderCount,
    0
  );

  return (
    <div className="space-y-6">
      {/* Studio Hero & Quick Actions */}
      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-[#121722] lg:flex-row lg:items-center">
        <div>
          <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
            <Sparkles className="h-3 w-3" />
            AI Multi-Agent Video Editing Studio
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            ClipForge Studio
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Upload footage or inspect a creator video URL, give the AI team editing instructions, review timeline edits, and export FFmpeg-rendered clips.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Quick Upload Modal
          </button>
          <Link
            href="/projects/new"
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-500"
          >
            <FolderPlus className="h-4 w-4" />
            New Project
          </Link>
        </div>
      </div>

      {/* Studio KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <div className="text-xs text-slate-500 dark:text-slate-400">Projects</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {projects.length}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Proposed Clips
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {totalClips}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Completed Renders
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {totalCompletedRenders}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Active Agent Runtime</span>
            <Bot className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-1 truncate text-sm font-bold text-slate-900 dark:text-white">
            {agentRuntime.activeProviderLabel}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {agentRuntime.fallbackReason
              ? agentRuntime.fallbackReason
              : agentRuntime.activeProviderId === "gemini"
                ? "Explicit Gemini cloud API active"
                : "No API key required for local studio mode"}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {/* Main Content Grid: Projects + Sidebar Activity/Renders */}
      <div className="grid gap-6 xl:grid-cols-12">
        <section className="space-y-4 xl:col-span-8">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Recent Projects ({projects.length})
            </h2>
          </div>

          {projects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-700 dark:bg-[#121722]">
              <Video className="mx-auto mb-3 h-10 w-10 text-slate-400" />
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                No projects yet
              </h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500 dark:text-slate-400">
                Create your first project with a local video file and AI editing instructions.
              </p>
              <Link
                href="/projects/new"
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
              >
                <FolderPlus className="h-4 w-4" />
                Create First Project
              </Link>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {projects.map((project) => (
                <article
                  key={project.id}
                  className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-indigo-400/60 dark:border-slate-800 dark:bg-[#121722] dark:hover:border-indigo-500/50"
                >
                  <div>
                    {/* Thumbnail header */}
                    <Link
                      href={`/projects/${project.id}`}
                      className="relative block aspect-[16/8] w-full overflow-hidden bg-slate-950"
                    >
                      {project.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={project.thumbnailUrl}
                          alt={project.title}
                          className="h-full w-full object-cover opacity-90 transition hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-900 via-[#141b2d] to-indigo-950/70">
                          <Film className="h-8 w-8 text-slate-600" />
                        </div>
                      )}
                      <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
                        <StatusBadge label={project.uiStatusLabel} />
                        {project.isDemoData && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-slate-950/80 px-2 py-0.5 text-[11px] font-medium text-amber-300 backdrop-blur">
                            <Info className="h-3 w-3" />
                            Demo
                          </span>
                        )}
                      </div>
                      <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5 rounded-md bg-slate-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-200 backdrop-blur">
                        <span>{project.outputAspectRatio}</span>
                        <span>·</span>
                        <span className="uppercase">{project.targetPlatform}</span>
                      </div>
                    </Link>

                    <div className="p-5">
                      {renamingProjectId === project.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            aria-label="New project title"
                            value={renameProjectDraft}
                            onChange={(e) => setRenameProjectDraft(e.target.value)}
                            maxLength={120}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            disabled={savingRename}
                            onClick={() => handleRenameProject(project.id)}
                            className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingProjectId(null)}
                            className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/projects/${project.id}`}
                            className="block text-base font-bold leading-snug text-slate-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-400"
                          >
                            {project.title}
                          </Link>
                          {!project.isDemoData && (
                            <button
                              type="button"
                              aria-label={`Rename project ${project.title}`}
                              onClick={() => {
                                setRenamingProjectId(project.id);
                                setRenameProjectDraft(project.title);
                              }}
                              className="mt-0.5 shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-500 dark:hover:bg-slate-800"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {(project.editingInstructions || project.description) && (
                        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                          {project.editingInstructions ?? project.description}
                        </p>
                      )}

                      <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                        <div>
                          <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <Clock className="h-3 w-3" />
                            Duration
                          </div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {formatDurationCompact(project.durationSec)}
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <Scissors className="h-3 w-3" />
                            Clips
                          </div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {project.candidateCount}
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <Film className="h-3 w-3" />
                            Renders
                          </div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {project.completedRenderCount}/{project.renderCount}
                          </div>
                        </div>
                      </div>

                      {project.activeJob &&
                        (project.activeJob.status === "QUEUED" ||
                          project.activeJob.status === "PROCESSING") && (
                          <div className="mt-3 space-y-1">
                            <div className="flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
                              <span>{project.activeJob.stageLabel}</span>
                              <span className="font-mono">
                                {project.activeJob.progress}%
                              </span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className="h-full bg-indigo-500 transition-all"
                                style={{ width: `${project.activeJob.progress}%` }}
                              />
                            </div>
                          </div>
                        )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 dark:border-slate-800">
                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {project.sourceFilename ??
                        (project.isDemoData ? "Metadata sample" : "Awaiting media")}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDelete(project)}
                        disabled={deletingId === project.id}
                        aria-label={`Delete ${project.title}`}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-40"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                      <Link
                        href={`/projects/${project.id}`}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                      >
                        Open Studio
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Right Sidebar: Recent Agent Activity & Recent Renders */}
        <aside className="space-y-6 xl:col-span-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Bot className="h-4 w-4 text-indigo-500" />
                Recent Agent Activity
              </h2>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Real DB status
              </span>
            </div>

            {recentTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                Agent task logs appear here once you launch your first editing workflow.
              </div>
            ) : (
              <div className="space-y-2.5">
                {recentTasks.slice(0, 6).map((task) => (
                  <Link
                    key={task.id}
                    href={`/projects/${task.projectId}`}
                    className="block rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs transition hover:border-indigo-500/40 dark:border-slate-800 dark:bg-slate-900/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {task.agentName}
                      </span>
                      <StatusBadge label={task.uiStatusLabel} />
                    </div>
                    {task.projectTitle && (
                      <div className="mt-1 truncate text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                        {task.projectTitle}
                      </div>
                    )}
                    <p className="mt-1 line-clamp-2 text-[11px] text-slate-600 dark:text-slate-400">
                      {task.latestActivity ?? task.summary ?? task.taskType}
                    </p>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Film className="h-4 w-4 text-emerald-500" />
                Recent Renders
              </h2>
            </div>

            {recentRenders.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                Finished MP4 exports will appear here for instant preview & download.
              </div>
            ) : (
              <div className="space-y-2.5">
                {recentRenders.map((render) => (
                  <div
                    key={render.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-950">
                        {render.thumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={render.thumbnailUrl}
                            alt={render.title ?? "Rendered clip"}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Play className="h-4 w-4 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <Link
                          href={`/projects/${render.projectId}/renders`}
                          className="block truncate font-semibold text-slate-900 hover:text-indigo-500 dark:text-white"
                        >
                          {render.title ?? render.candidateTitle ?? "Clip Export"}
                        </Link>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {render.aspectRatio} · {formatDurationCompact(render.durationSec)} ·{" "}
                          {formatBytes(render.fileSizeBytes)}
                        </div>
                      </div>
                    </div>

                    {render.downloadUrl && (
                      <a
                        href={render.downloadUrl}
                        download
                        aria-label={`Download ${render.title ?? "render"}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      <CreateProjectModal
        open={modalOpen}
        maxUploadSizeMb={maxUploadSizeMb}
        onClose={() => setModalOpen(false)}
        onCreated={(newProjectId) => {
          setModalOpen(false);
          router.push(`/projects/${newProjectId}`);
          router.refresh();
        }}
      />
    </div>
  );
}
