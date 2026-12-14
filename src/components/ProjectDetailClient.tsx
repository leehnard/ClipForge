"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ExternalLink,
  FileVideo,
  Film,
  Info,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  cn,
  formatBytes,
  formatDurationCompact,
  formatTimecode,
} from "@/lib/format";
import type {
  SerializedClipCandidate,
  SerializedProcessingJob,
  SerializedProjectSummary,
  SerializedRenderOutput,
  SerializedSourceVideo,
  SerializedTranscriptSegment,
} from "@/lib/serializers";
import { StatusBadge } from "./StatusBadge";
import { UploadVideoForm } from "./UploadVideoForm";

interface ProjectDetailClientProps {
  initialProject: SerializedProjectSummary;
  initialSourceVideo: SerializedSourceVideo | null;
  initialJobs: SerializedProcessingJob[];
  initialTranscript: SerializedTranscriptSegment[];
  initialCandidates: SerializedClipCandidate[];
  initialRenders: SerializedRenderOutput[];
  maxUploadSizeMb: number;
}

export function ProjectDetailClient({
  initialProject,
  initialSourceVideo,
  initialJobs,
  initialTranscript,
  initialCandidates,
  initialRenders,
  maxUploadSizeMb,
}: ProjectDetailClientProps) {
  const router = useRouter();
  const [project, setProject] = useState(initialProject);
  const [sourceVideo, setSourceVideo] = useState(initialSourceVideo);
  const [jobs, setJobs] = useState(initialJobs);
  const [transcript, setTranscript] = useState(initialTranscript);
  const [candidates, setCandidates] = useState(initialCandidates);
  const [renders, setRenders] = useState(initialRenders);

  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<"score" | "time">("score");
  const [reanalyzing, setReanalyzing] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [updatingCandidateId, setUpdatingCandidateId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshFullProject = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${project.id}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        project: SerializedProjectSummary;
        sourceVideo: SerializedSourceVideo | null;
        jobs: SerializedProcessingJob[];
        transcriptSegments: SerializedTranscriptSegment[];
        candidates: SerializedClipCandidate[];
        renders: SerializedRenderOutput[];
      };
      setProject(data.project);
      setSourceVideo(data.sourceVideo);
      setJobs(data.jobs);
      setTranscript(data.transcriptSegments);
      setCandidates(data.candidates);
      setRenders(data.renders);
    } catch {
      // Ignore transient refresh error
    }
  }, [project.id]);

  const hasActiveJobs = jobs.some(
    (j) => j.status === "QUEUED" || j.status === "PROCESSING"
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(async () => {
      try {
        const res = await fetch(`/api/projects/${project.id}/jobs`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          jobs: SerializedProcessingJob[];
        };
        setJobs(data.jobs);
        const stillRunning = data.jobs.some(
          (j) => j.status === "QUEUED" || j.status === "PROCESSING"
        );
        if (!stillRunning) {
          await refreshFullProject();
        }
      } catch {
        // Ignore polling errors
      }
    }, 2500);

    return () => clearInterval(id);
  }, [hasActiveJobs, project.id, refreshFullProject]);

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId);
    setActionError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/retry`, { method: "POST" });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to retry job.");
      }
      await refreshFullProject();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Retry failed.");
    } finally {
      setRetryingJobId(null);
    }
  };

  const handleReanalyze = async () => {
    setReanalyzing(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/reanalyze`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to start highlight analysis.");
      }
      await refreshFullProject();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Re-analysis failed.");
    } finally {
      setReanalyzing(false);
    }
  };

  const handleCandidateStatus = async (
    candidateId: string,
    candidateStatus: "PROPOSED" | "APPROVED" | "REJECTED"
  ) => {
    setUpdatingCandidateId(candidateId);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ candidateStatus }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Failed to update candidate status.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === candidateId ? data.candidate! : c))
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setUpdatingCandidateId(null);
    }
  };

  const filteredTranscript = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return transcript;
    return transcript.filter(
      (seg) =>
        seg.text.toLowerCase().includes(q) ||
        (seg.speaker && seg.speaker.toLowerCase().includes(q))
    );
  }, [transcript, transcriptQuery]);

  const filteredCandidates = useMemo(() => {
    const list =
      statusFilter === "ALL"
        ? candidates
        : candidates.filter((c) => c.status === statusFilter);
    return [...list].sort((a, b) =>
      sortBy === "score" ? b.score - a.score : a.startSec - b.startSec
    );
  }, [candidates, statusFilter, sortBy]);

  const latestActiveOrFailedJob = jobs.find(
    (j) =>
      j.status === "QUEUED" || j.status === "PROCESSING" || j.status === "FAILED"
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Projects
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {project.title}
            </h1>
            <StatusBadge label={project.uiStatusLabel} />
          </div>
          {project.description && (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {project.description}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!project.isDemoData && transcript.length > 0 && (
            <button
              type="button"
              onClick={handleReanalyze}
              disabled={reanalyzing || hasActiveJobs}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", reanalyzing && "animate-spin")} />
              Re-run Highlight Analysis
            </button>
          )}

          <Link
            href={`/projects/${project.id}/renders`}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            <Film className="h-3.5 w-3.5" />
            Render Outputs ({renders.length})
          </Link>
        </div>
      </div>

      {project.isDemoData && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-900 dark:text-amber-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div>
            <div className="font-semibold">
              Sample Demo Project (Metadata Only)
            </div>
            <p className="mt-0.5 leading-relaxed opacity-90">
              This seeded project showcases transcript segments and AI recommendation metadata without pretending to have processed video files. To transcribe and render real 9:16 MP4 clips, return to the dashboard and upload your own video.
            </p>
          </div>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
        >
          {actionError}
        </div>
      )}

      {latestActiveOrFailedJob && (
        <div
          className={cn(
            "rounded-2xl border p-4",
            latestActiveOrFailedJob.status === "FAILED"
              ? "border-rose-500/40 bg-rose-500/10"
              : "border-indigo-500/30 bg-indigo-500/10"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <StatusBadge label={latestActiveOrFailedJob.uiStatusLabel} />
              <div className="text-sm font-medium text-slate-900 dark:text-white">
                {latestActiveOrFailedJob.type === "EXTRACT_AND_TRANSCRIBE"
                  ? "Extracting audio & generating timestamped transcript"
                  : latestActiveOrFailedJob.type === "ANALYZE_CLIPS"
                    ? "Analyzing chronological chunks for highlight candidates"
                    : "Rendering 9:16 MP4 clip"}
              </div>
            </div>

            {latestActiveOrFailedJob.status === "FAILED" ? (
              <button
                type="button"
                onClick={() => handleRetryJob(latestActiveOrFailedJob.id)}
                disabled={retryingJobId === latestActiveOrFailedJob.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry Job
              </button>
            ) : (
              <span className="font-mono text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                {latestActiveOrFailedJob.progress}%
              </span>
            )}
          </div>

          {latestActiveOrFailedJob.status === "FAILED" ? (
            <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">
              {latestActiveOrFailedJob.errorMessage ??
                "Background processing failed. Check worker logs and retry."}
            </p>
          ) : (
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className="h-full bg-indigo-500 transition-all duration-300"
                style={{ width: `${latestActiveOrFailedJob.progress}%` }}
              />
            </div>
          )}
        </div>
      )}

      {!sourceVideo && !project.isDemoData && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <h2 className="mb-1 text-base font-bold text-slate-900 dark:text-white">
            Upload Source Video
          </h2>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            This project is a draft. Upload your local video file to start transcription and highlight discovery.
          </p>
          <UploadVideoForm
            projectId={project.id}
            maxUploadSizeMb={maxUploadSizeMb}
            onCompleted={() => {
              void refreshFullProject();
              router.refresh();
            }}
          />
        </div>
      )}

      {sourceVideo && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                <FileVideo className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-slate-900 dark:text-white">
                  {sourceVideo.originalFilename}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {formatBytes(sourceVideo.fileSizeBytes)} ·{" "}
                  {sourceVideo.width && sourceVideo.height
                    ? `${sourceVideo.width}×${sourceVideo.height}`
                    : "Inspecting resolution"}{" "}
                  · {formatDurationCompact(sourceVideo.durationSec)} ·{" "}
                  {sourceVideo.videoCodec ?? "video"}/
                  {sourceVideo.audioCodec ?? "audio"}
                </div>
              </div>
            </div>

            {project.referenceUrl && (
              <a
                href={project.referenceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <span>Reference Link (Metadata Only)</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Candidate Clips List */}
        <section className="space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900 dark:text-white">
                <Scissors className="h-4 w-4 text-indigo-500" />
                Candidate Highlight Clips ({filteredCandidates.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                AI recommendations grounded in the transcript — review timing and captions before explicit rendering.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label="Filter candidates by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="ALL">All statuses</option>
                <option value="PROPOSED">Proposed</option>
                <option value="APPROVED">Approved</option>
                <option value="RENDERED">Rendered</option>
                <option value="REJECTED">Rejected</option>
              </select>

              <select
                aria-label="Sort candidates"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "score" | "time")}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="score">Highest score</option>
                <option value="time">Chronological</option>
              </select>
            </div>
          </div>

          {filteredCandidates.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-[#121722] dark:text-slate-400">
              {hasActiveJobs
                ? "Processing video and analyzing transcript chunks for highlight moments..."
                : "No clip candidates match the current filter."}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredCandidates.map((cand) => (
                <article
                  key={cand.id}
                  className={cn(
                    "rounded-2xl border bg-white p-5 shadow-sm transition dark:bg-[#121722]",
                    cand.status === "REJECTED"
                      ? "border-slate-200/70 opacity-65 dark:border-slate-800/70"
                      : "border-slate-200 dark:border-slate-800"
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 px-2 py-0.5 font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          {cand.score}/100
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {formatTimecode(cand.startSec)} →{" "}
                          {formatTimecode(cand.endSec)} ({cand.durationSec.toFixed(1)}s)
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300">
                          <Sparkles className="h-3 w-3 text-violet-500" />
                          AI Recommendation
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        {cand.title}
                      </h3>
                    </div>

                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide",
                        cand.status === "RENDERED"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : cand.status === "APPROVED"
                            ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                            : cand.status === "REJECTED"
                              ? "bg-slate-500/15 text-slate-600 dark:text-slate-400"
                              : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                      )}
                    >
                      {cand.status}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {cand.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>

                  <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                    “{cand.transcriptExcerpt}”
                  </div>

                  <p className="mt-2.5 flex items-start gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                    <span>
                      <strong className="font-semibold text-slate-700 dark:text-slate-300">
                        Why selected:
                      </strong>{" "}
                      {cand.selectionReason}
                    </span>
                  </p>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={updatingCandidateId === cand.id}
                        onClick={() =>
                          handleCandidateStatus(
                            cand.id,
                            cand.status === "APPROVED" ? "PROPOSED" : "APPROVED"
                          )
                        }
                        className={cn(
                          "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition",
                          cand.status === "APPROVED"
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        )}
                      >
                        <Check className="h-3.5 w-3.5" />
                        {cand.status === "APPROVED" ? "Approved" : "Approve"}
                      </button>
                      <button
                        type="button"
                        disabled={updatingCandidateId === cand.id}
                        onClick={() =>
                          handleCandidateStatus(
                            cand.id,
                            cand.status === "REJECTED" ? "PROPOSED" : "REJECTED"
                          )
                        }
                        className={cn(
                          "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition",
                          cand.status === "REJECTED"
                            ? "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        )}
                      >
                        <X className="h-3.5 w-3.5" />
                        {cand.status === "REJECTED" ? "Rejected" : "Reject"}
                      </button>
                    </div>

                    <Link
                      href={`/projects/${project.id}/clips/${cand.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                    >
                      Open in Clip Editor
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Transcript Panel */}
        <aside className="lg:col-span-5">
          <div className="sticky top-20 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Transcript ({transcript.length})
              </h2>
              {transcript[0] && (
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {transcript[0].provider}
                </span>
              )}
            </div>

            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={transcriptQuery}
                onChange={(e) => setTranscriptQuery(e.target.value)}
                placeholder="Search transcript text or speaker..."
                className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="max-h-[68vh] space-y-2.5 overflow-y-auto pr-1">
              {filteredTranscript.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {transcript.length === 0
                    ? "Transcript will appear once audio extraction completes."
                    : "No transcript segments match your search."}
                </div>
              ) : (
                filteredTranscript.map((seg) => (
                  <div
                    key={seg.id}
                    className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                        {formatTimecode(seg.startSec)} – {formatTimecode(seg.endSec)}
                      </span>
                      {seg.speaker && (
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {seg.speaker}
                        </span>
                      )}
                    </div>
                    <p className="leading-relaxed text-slate-800 dark:text-slate-200">
                      {seg.text}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
