"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Download,
  Edit3,
  Film,
  FolderOpen,
  Loader2,
  RotateCcw,
  Save,
  Scissors,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { cn, formatBytes, formatDurationCompact } from "@/lib/format";
import type {
  SerializedProjectSummary,
  SerializedRenderOutput,
} from "@/lib/serializers";
import { StatusBadge } from "./StatusBadge";

interface RenderOutputsClientProps {
  initialProject: SerializedProjectSummary;
  initialRenders: SerializedRenderOutput[];
}

export function RenderOutputsClient({
  initialProject,
  initialRenders,
}: RenderOutputsClientProps) {
  const [project, setProject] = useState(initialProject);
  const [renders, setRenders] = useState(initialRenders);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [rerenderingCandId, setRerenderingCandId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDesktop, setIsDesktop] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [savingRenderId, setSavingRenderId] = useState<string | null>(null);
  const [savedPaths, setSavedPaths] = useState<Record<string, string>>({});
  const [defaultExportDir, setDefaultExportDir] = useState<string | null>(null);
  const prevActiveCountRef = useRef<number>(
    initialRenders.filter(
      (r) => r.status === "QUEUED" || r.status === "PROCESSING"
    ).length
  );

  const hasActiveRenders = renders.some(
    (r) => r.status === "QUEUED" || r.status === "PROCESSING"
  );

  useEffect(() => {
    const desktop = window.clipforgeDesktop;
    setIsDesktop(Boolean(desktop?.isDesktop));
    if (desktop?.isDesktop) {
      void desktop
        .getAppInfo()
        .then((info) => setDefaultExportDir(info.defaultExportDir))
        .catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const desktop = window.clipforgeDesktop;
    if (!desktop?.isDesktop) return;
    const active = renders.filter(
      (r) => r.status === "QUEUED" || r.status === "PROCESSING"
    );
    if (active.length > 0) {
      const avg =
        active.reduce((sum, r) => sum + (r.progress || 0), 0) /
        active.length /
        100;
      desktop.setTaskbarProgress(Math.max(0.05, Math.min(0.99, avg)));
    } else {
      desktop.setTaskbarProgress(null);
      if (prevActiveCountRef.current > 0) {
        const succeededCount = renders.filter(
          (r) => r.status === "SUCCEEDED"
        ).length;
        if (succeededCount > 0) {
          desktop.notify(
            "ClipForge Render Complete",
            `${succeededCount} rendered clip(s) ready in ${project.title}.`
          );
        }
      }
    }
    prevActiveCountRef.current = active.length;
  }, [renders, project.title]);

  const refreshRenders = useCallback(async () => {
    const res = await fetch(`/api/projects/${project.id}/renders`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as {
        project: SerializedProjectSummary;
        renders: SerializedRenderOutput[];
      };
      setProject(data.project);
      setRenders(data.renders);
    }
  }, [project.id]);

  useEffect(() => {
    if (!hasActiveRenders) return;
    const id = setInterval(() => {
      void refreshRenders().catch(() => undefined);
    }, 2500);
    return () => clearInterval(id);
  }, [hasActiveRenders, refreshRenders]);

  const handleRetry = async (processingJobId: string) => {
    setRetryingJobId(processingJobId);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${processingJobId}/retry`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to retry render.");
      }
      await refreshRenders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Retry failed.");
    } finally {
      setRetryingJobId(null);
    }
  };

  const handleRename = async (renderId: string) => {
    if (!renameText.trim()) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/renders/${renderId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: renameText.trim() }),
        }
      );
      const data = (await res.json()) as {
        renderOutput?: SerializedRenderOutput;
        error?: string;
      };
      if (!res.ok || !data.renderOutput) {
        throw new Error(data.error ?? "Failed to rename render.");
      }
      setRenders((prev) =>
        prev.map((r) => (r.id === renderId ? data.renderOutput! : r))
      );
      setRenamingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rename failed.");
    }
  };

  const handleDelete = async (renderId: string) => {
    if (!window.confirm("Delete this rendered video output?")) return;
    setDeletingId(renderId);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/renders/${renderId}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? "Delete failed.");
      }
      setRenders((prev) => prev.filter((r) => r.id !== renderId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleRenderNewVersion = async (candidateId: string) => {
    setRerenderingCandId(candidateId);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${candidateId}/render`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: true }),
        }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Failed to queue new render.");
      await refreshRenders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to queue new version.");
    } finally {
      setRerenderingCandId(null);
    }
  };

  const toSafeExportFilename = (render: SerializedRenderOutput) => {
    const raw = (render.title ?? render.candidateTitle ?? `clip-${render.id.slice(-6)}`)
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    return `${raw || `clip-${render.id.slice(-6)}`}.mp4`;
  };

  const handleDesktopSaveAs = async (render: SerializedRenderOutput) => {
    const desktop = window.clipforgeDesktop;
    if (!desktop?.isDesktop || !render.downloadUrl) return;
    setSavingRenderId(render.id);
    setError(null);
    setNotice(null);
    try {
      const dialogRes = await desktop.saveFileDialog({
        defaultName: toSafeExportFilename(render),
        filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
      });
      if (dialogRes.canceled || !dialogRes.filePath) return;

      const dlRes = await desktop.downloadToFile({
        url: render.downloadUrl,
        targetPath: dialogRes.filePath,
      });
      if (!dlRes.ok) {
        throw new Error(dlRes.error ?? "Failed to save clip to disk.");
      }
      setSavedPaths((prev) => ({ ...prev, [render.id]: dialogRes.filePath! }));
      setNotice(`Saved clip to ${dialogRes.filePath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save As failed.");
    } finally {
      setSavingRenderId(null);
    }
  };

  const handleDesktopExportAll = async () => {
    const desktop = window.clipforgeDesktop;
    if (!desktop?.isDesktop) return;
    const succeeded = renders.filter(
      (r) => r.status === "SUCCEEDED" && Boolean(r.downloadUrl)
    );
    if (succeeded.length === 0) return;

    setExportingAll(true);
    setError(null);
    setNotice(null);
    try {
      const folderRes = await desktop.chooseFolderDialog({
        title: "Export All Approved Clips to Folder",
        defaultPath: defaultExportDir ?? undefined,
      });
      if (folderRes.canceled || !folderRes.folderPath) return;

      const usedNames = new Set<string>();
      const items = succeeded.map((r, idx) => {
        let filename = toSafeExportFilename(r);
        if (usedNames.has(filename.toLowerCase())) {
          filename = filename.replace(/\.mp4$/i, `-${idx + 1}.mp4`);
        }
        usedNames.add(filename.toLowerCase());
        return { url: r.downloadUrl!, filename };
      });

      const res = await desktop.exportFilesToFolder({
        items,
        folderPath: folderRes.folderPath,
      });
      if (res.failed.length > 0) {
        setError(`Exported ${res.exported} clip(s); failed: ${res.failed.join(", ")}`);
      } else {
        setNotice(`Exported ${res.exported} clip(s) to ${folderRes.folderPath}`);
        desktop.notify(
          "ClipForge Export Complete",
          `Exported ${res.exported} clip(s) to ${folderRes.folderPath}.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch export failed.");
    } finally {
      setExportingAll(false);
    }
  };

  const handleDesktopReveal = async (render: SerializedRenderOutput) => {
    const desktop = window.clipforgeDesktop;
    if (!desktop?.isDesktop) return;
    const target = savedPaths[render.id] || defaultExportDir;
    if (target) {
      await desktop.revealInExplorer(target);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href={`/projects/${project.id}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to {project.title} Studio
          </Link>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Rendered Studio Outputs
            </h1>
            <StatusBadge label={project.uiStatusLabel} />
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            FFmpeg H.264/AAC renders verified by the Quality Control Agent. Preview, rename, delete, re-edit, or render another version.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isDesktop &&
            renders.some((r) => r.status === "SUCCEEDED" && r.downloadUrl) && (
              <button
                type="button"
                disabled={exportingAll}
                onClick={() => void handleDesktopExportAll()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {exportingAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5" />
                )}
                Export All Approved Clips to Folder…
              </button>
            )}
          <Link
            href={`/projects/${project.id}`}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Scissors className="h-3.5 w-3.5" />
            Open Studio Workspace
          </Link>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {renders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-[#121722]">
          <Film className="mx-auto mb-3 h-10 w-10 text-slate-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            No renders started yet
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
            Open any candidate clip in the studio, review properties & captions, and click Render.
          </p>
          <Link
            href={`/projects/${project.id}`}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Back to Studio
          </Link>
        </div>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {renders.map((render) => (
            <article
              key={render.id}
              className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-[#121722]"
            >
              <div>
                <div className="flex aspect-[9/12] items-center justify-center bg-slate-950 p-3">
                  {render.status === "SUCCEEDED" && render.previewUrl ? (
                    <video
                      src={render.previewUrl}
                      poster={render.thumbnailUrl ?? undefined}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-full max-h-[420px] w-auto rounded-lg shadow-lg"
                    />
                  ) : render.status === "FAILED" ? (
                    <div className="max-w-xs space-y-3 text-center">
                      <AlertCircle className="mx-auto h-9 w-9 text-rose-400" />
                      <div className="text-sm font-semibold text-rose-200">
                        Render Failed
                      </div>
                      <p className="text-xs leading-relaxed text-rose-300/90">
                        {render.errorMessage ??
                          "FFmpeg worker encountered an error rendering this clip."}
                      </p>
                    </div>
                  ) : (
                    <div className="w-full max-w-[240px] space-y-3 text-center">
                      <Loader2 className="mx-auto h-8 w-8 animate-spin text-indigo-400" />
                      <div className="text-xs font-semibold text-slate-200">
                        {render.uiStatusLabel} ({render.progress}%)
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full bg-indigo-500 transition-all duration-300"
                          style={{ width: `${render.progress}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    {renamingId === render.id ? (
                      <div className="flex flex-1 items-center gap-1.5">
                        <input
                          type="text"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleRename(render.id)}
                          className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <div className="flex min-w-0 items-center gap-1.5">
                        <h2 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                          {render.title ?? render.candidateTitle ?? "Short-form Clip"}
                        </h2>
                        <button
                          type="button"
                          aria-label={`Rename ${render.title ?? "render"}`}
                          onClick={() => {
                            setRenamingId(render.id);
                            setRenameText(
                              render.title ?? render.candidateTitle ?? "Short-form Clip"
                            );
                          }}
                          className="text-slate-400 hover:text-indigo-500"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <StatusBadge label={render.uiStatusLabel} />
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-mono dark:bg-slate-800">
                      {render.aspectRatio}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
                      {render.captionTheme}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
                      Crop: {render.cropMode}
                    </span>
                    {render.qcStatus && (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium",
                          render.qcStatus === "PASSED"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : render.qcStatus === "FAILED" ||
                                render.qcStatus === "ERROR"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        )}
                      >
                        {render.qcStatus === "FAILED" ||
                        render.qcStatus === "ERROR" ? (
                          <AlertCircle className="h-3 w-3" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" />
                        )}
                        QC {render.qcStatus}
                      </span>
                    )}
                  </div>

                  {render.qcReport?.summary && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {render.qcReport.summary}
                    </p>
                  )}

                  {render.qcReport?.issues?.some((i) => i.severity === "warning") && (
                    <div className="space-y-1 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[10px] text-amber-800 dark:text-amber-200">
                      {render.qcReport.issues
                        .filter((i) => i.severity === "warning")
                        .map((w, idx) => (
                          <div key={idx}>{w.message}</div>
                        ))}
                    </div>
                  )}

                  {render.status === "SUCCEEDED" && (
                    <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-900/60">
                      <div>
                        <span className="block text-slate-500">Resolution</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {render.width ?? 1080}×{render.height ?? 1920}
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-500">Duration</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {formatDurationCompact(render.durationSec)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-500">Size</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {formatBytes(render.fileSizeBytes)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Link
                    href={`/projects/${project.id}/clips/${render.candidateId}`}
                    className="text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                  >
                    Re-edit
                  </Link>
                  <button
                    type="button"
                    disabled={rerenderingCandId === render.candidateId}
                    onClick={() => handleRenderNewVersion(render.candidateId)}
                    className="text-xs font-semibold text-indigo-600 hover:underline disabled:opacity-50 dark:text-indigo-400"
                  >
                    New Version
                  </button>
                  <button
                    type="button"
                    disabled={deletingId === render.id}
                    onClick={() => handleDelete(render.id)}
                    aria-label={`Delete render ${render.title ?? render.id}`}
                    className="text-slate-400 hover:text-rose-500 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {render.status === "FAILED" || render.status === "CANCELLED" ? (
                  <button
                    type="button"
                    disabled={retryingJobId === render.processingJobId}
                    onClick={() => handleRetry(render.processingJobId)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Render
                  </button>
                ) : render.status === "SUCCEEDED" && render.downloadUrl ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isDesktop && (
                      <>
                        <button
                          type="button"
                          disabled={savingRenderId === render.id}
                          onClick={() => void handleDesktopSaveAs(render)}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                        >
                          {savingRenderId === render.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          Save As…
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDesktopReveal(render)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Show in File Explorer
                        </button>
                      </>
                    )}
                    <a
                      href={render.downloadUrl}
                      download
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download MP4
                    </a>
                  </div>
                ) : (
                  <span className="text-[11px] text-slate-500">
                    Waiting for worker...
                  </span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
