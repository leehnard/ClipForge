"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  Download,
  Edit3,
  Eye,
  FileText,
  Film,
  FolderOpen,
  Info,
  Loader2,
  Pause,
  Play,
  Redo2,
  RefreshCw,
  Repeat,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Share2,
  ShieldCheck,
  Sliders,
  Sparkles,
  Subtitles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type { CaptionTheme, CropMode } from "@prisma/client";
import type { AgentRuntimeSummary } from "@/lib/agents/types";
import {
  isPlaceholderTranscriptSegments,
  type TranscriptRuntimeStatus,
} from "@/lib/captions/transcript-status";
import { resolveAspectRatioDimensions } from "@/lib/ffmpeg/crop";
import {
  cn,
  formatBytes,
  formatTimecode,
} from "@/lib/format";
import type {
  CaptionCueOverride,
  SerializedAgentTask,
  SerializedAgentWorkflowRun,
  SerializedClipCandidate,
  SerializedProcessingJob,
  SerializedProjectSummary,
  SerializedRenderOutput,
  SerializedSourceVideo,
  SerializedTranscriptSegment,
} from "@/lib/serializers";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  type AspectRatio,
  type CreativeSuggestion,
  type ReframeMode,
  type RenderSettings,
  type SocialCaptionStyle,
  type SocialPlatform,
  type StreamLayoutConfig,
} from "@/lib/validation/clip";
import {
  ALLOWED_TRANSCRIPTION_LANGUAGES,
  TRANSCRIPTION_LANGUAGE_LABELS,
  type TranscriptionLanguage,
} from "@/lib/validation/upload";
import { AgentActivityPanel } from "./AgentActivityPanel";
import { AiSuggestionsPanel } from "./AiSuggestionsPanel";
import { CaptionStudioPanel } from "./CaptionStudioPanel";
import { ClipPropertiesPanel } from "./ClipPropertiesPanel";
import { InteractiveCropStage } from "./InteractiveCropStage";
import { SocialCaptionsPanel } from "./SocialCaptionsPanel";
import { StatusBadge } from "./StatusBadge";
import {
  findNearestSubjectBox,
  LiveCaptionOverlay,
  interpolateGameplayX,
} from "./StreamSplitPreview";
import { StudioTimeline } from "./StudioTimeline";
import { UploadVideoForm } from "./UploadVideoForm";

interface StudioWorkspaceClientProps {
  initialProject: SerializedProjectSummary;
  initialSourceVideo: SerializedSourceVideo | null;
  initialJobs: SerializedProcessingJob[];
  initialTranscript: SerializedTranscriptSegment[];
  initialCandidates: SerializedClipCandidate[];
  initialRenders: SerializedRenderOutput[];
  initialWorkflowRun: SerializedAgentWorkflowRun | null;
  initialAgentRuntime: AgentRuntimeSummary;
  initialTranscriptRuntime?: TranscriptRuntimeStatus;
  maxUploadSizeMb: number;
}

function normalizeAspect(raw?: string | null): AspectRatio {
  if (raw && (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(raw)) {
    return raw as AspectRatio;
  }
  return "9:16";
}

function buildCuesForCandidate(
  candidate: SerializedClipCandidate | null,
  transcript: SerializedTranscriptSegment[],
  startSec: number,
  endSec: number
): CaptionCueOverride[] {
  if (!candidate) return [];
  const existing = candidate.edit?.captionSegments ?? [];
  if (existing.length > 0) return existing;
  return transcript
    .filter((s) => s.endSec > startSec && s.startSec < endSec)
    .map((s, idx) => ({
      id: `cue-${idx + 1}`,
      startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
      endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
      text: s.text,
    }));
}

export function StudioWorkspaceClient({
  initialProject,
  initialSourceVideo,
  initialJobs,
  initialTranscript,
  initialCandidates,
  initialRenders,
  initialWorkflowRun,
  initialAgentRuntime,
  initialTranscriptRuntime,
  maxUploadSizeMb,
}: StudioWorkspaceClientProps) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const subtitleUploadInputRef = useRef<HTMLInputElement | null>(null);

  const [project, setProject] = useState(initialProject);
  const [sourceVideo, setSourceVideo] = useState(initialSourceVideo);
  const [jobs, setJobs] = useState(initialJobs);
  const [transcript, setTranscript] = useState(initialTranscript);
  const [candidates, setCandidates] = useState(initialCandidates);
  const [renders, setRenders] = useState(initialRenders);
  const [workflowRun, setWorkflowRun] = useState(initialWorkflowRun);
  const [agentRuntime, setAgentRuntime] = useState(initialAgentRuntime);
  const [transcriptRuntime, setTranscriptRuntime] = useState(
    initialTranscriptRuntime
  );
  const [downloadingWhisperModel, setDownloadingWhisperModel] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [savedRenderPaths, setSavedRenderPaths] = useState<
    Record<string, string>
  >({});

  useEffect(() => {
    setIsDesktop(Boolean(window.clipforgeDesktop?.isDesktop));
  }, []);

  const [leftTab, setLeftTab] = useState<"clips" | "renders">("clips");
  const [rightTab, setRightTab] = useState<
    "agents" | "properties" | "captions" | "assistant" | "social" | "transcript"
  >(initialCandidates.length > 0 ? "properties" : "agents");
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(
    initialCandidates[0]?.id ?? null
  );
  const [previewRenderId, setPreviewRenderId] = useState<string | null>(null);

  // Editable project brief state
  const [editingBriefOpen, setEditingBriefOpen] = useState(false);
  const [briefInstructions, setBriefInstructions] = useState(
    initialProject.editingInstructions ?? ""
  );
  const [briefPlatform, setBriefPlatform] = useState(initialProject.targetPlatform);
  const [briefAspect, setBriefAspect] = useState<AspectRatio>(
    normalizeAspect(initialProject.outputAspectRatio)
  );
  const [briefStyle, setBriefStyle] = useState(initialProject.editingStyle);
  const [briefClipCount, setBriefClipCount] = useState(initialProject.desiredClipCount);

  // Active clip edit form state
  const selectedCandidate = useMemo(
    () => candidates.find((c) => c.id === selectedCandidateId) ?? candidates[0] ?? null,
    [candidates, selectedCandidateId]
  );

  const [titleText, setTitleText] = useState(
    selectedCandidate?.edit?.titleText ?? selectedCandidate?.title ?? ""
  );
  const [startSec, setStartSec] = useState(
    selectedCandidate?.edit?.startSec ?? selectedCandidate?.startSec ?? 0
  );
  const [endSec, setEndSec] = useState(
    selectedCandidate?.edit?.endSec ?? selectedCandidate?.endSec ?? 15
  );
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    normalizeAspect(
      selectedCandidate?.edit?.aspectRatio ??
        selectedCandidate?.suggestedAspectRatio ??
        initialProject.outputAspectRatio
    )
  );
  const [cropMode, setCropMode] = useState<CropMode>(
    selectedCandidate?.edit?.cropMode ??
      selectedCandidate?.suggestedCropMode ??
      "AUTO"
  );
  const [customX, setCustomX] = useState(
    selectedCandidate?.edit?.customCropX ?? 0.22
  );
  const [customY, setCustomY] = useState(
    selectedCandidate?.edit?.customCropY ?? 0
  );
  const [customWidth, setCustomWidth] = useState(
    selectedCandidate?.edit?.customCropWidth ?? 0.56
  );
  const [customHeight, setCustomHeight] = useState(
    selectedCandidate?.edit?.customCropHeight ?? 1
  );
  const [captionTheme, setCaptionTheme] = useState<CaptionTheme>(
    selectedCandidate?.edit?.captionTheme ?? initialProject.defaultCaptionTheme
  );
  const [renderSettings, setRenderSettings] = useState<RenderSettings>(
    selectedCandidate?.edit?.renderSettings ?? { ...DEFAULT_RENDER_SETTINGS }
  );
  const [normalizeAudio, setNormalizeAudio] = useState(
    selectedCandidate?.edit?.normalizeAudio ?? true
  );
  const [captionCues, setCaptionCues] = useState<CaptionCueOverride[]>(() =>
    buildCuesForCandidate(
      selectedCandidate,
      initialTranscript,
      selectedCandidate?.edit?.startSec ?? selectedCandidate?.startSec ?? 0,
      selectedCandidate?.edit?.endSec ?? selectedCandidate?.endSec ?? 15
    )
  );

  const loadCandidateIntoEditor = useCallback(
    (cand: SerializedClipCandidate | null, segs: SerializedTranscriptSegment[]) => {
      if (!cand) return;
      const s = cand.edit?.startSec ?? cand.startSec;
      const e = cand.edit?.endSec ?? cand.endSec;
      setSelectedCandidateId(cand.id);
      setPreviewRenderId(null);
      setTitleText(cand.edit?.titleText ?? cand.title);
      setStartSec(s);
      setEndSec(e);
      setAspectRatio(
        normalizeAspect(
          cand.edit?.aspectRatio ?? cand.suggestedAspectRatio ?? project.outputAspectRatio
        )
      );
      setCropMode(cand.edit?.cropMode ?? cand.suggestedCropMode ?? "AUTO");
      setCustomX(cand.edit?.customCropX ?? 0.22);
      setCustomY(cand.edit?.customCropY ?? 0);
      setCustomWidth(cand.edit?.customCropWidth ?? 0.56);
      setCustomHeight(cand.edit?.customCropHeight ?? 1);
      setCaptionTheme(cand.edit?.captionTheme ?? project.defaultCaptionTheme);
      setRenderSettings(
        cand.edit?.renderSettings ?? { ...DEFAULT_RENDER_SETTINGS }
      );
      setEditUndoStack([]);
      setEditRedoStack([]);
      setPreviewSuggestion(null);
      setPreviewCompareOriginal(false);
      setPreviewMonitorMode("split");
      setNormalizeAudio(cand.edit?.normalizeAudio ?? true);
      setCaptionCues(buildCuesForCandidate(cand, segs, s, e));
      if (videoRef.current) {
        videoRef.current.currentTime = s;
      }
      setPlayheadSec(s);
    },
    [project.defaultCaptionTheme, project.outputAspectRatio]
  );

  // Playback & UI state
  const [playheadSec, setPlayheadSec] = useState<number>(startSec);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState(true);
  const [previewMonitorMode, setPreviewMonitorMode] = useState<"split" | "source">(
    "split"
  );
  const [detectingLayout, setDetectingLayout] = useState(false);
  const [streamLayoutNotice, setStreamLayoutNotice] = useState<string | null>(null);

  type EditSnapshot = {
    startSec: number;
    endSec: number;
    aspectRatio: AspectRatio;
    cropMode: CropMode;
    captionTheme: CaptionTheme;
    renderSettings: RenderSettings;
    normalizeAudio: boolean;
  };
  const [editUndoStack, setEditUndoStack] = useState<EditSnapshot[]>([]);
  const [editRedoStack, setEditRedoStack] = useState<EditSnapshot[]>([]);
  const lastUndoPushMsRef = useRef<number>(0);

  const [previewSuggestion, setPreviewSuggestion] =
    useState<CreativeSuggestion | null>(null);
  const [previewCompareOriginal, setPreviewCompareOriginal] = useState(false);
  const [isReframing, setIsReframing] = useState(false);
  const [isBatchApplying, setIsBatchApplying] = useState(false);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);
  const [isRegeneratingSuggestions, setIsRegeneratingSuggestions] =
    useState(false);
  const [isGeneratingSocial, setIsGeneratingSocial] = useState(false);

  const captureUndoPoint = useCallback(() => {
    const now = Date.now();
    if (now - lastUndoPushMsRef.current < 300) return;
    lastUndoPushMsRef.current = now;
    setEditUndoStack((prev) =>
      [
        ...prev,
        {
          startSec,
          endSec,
          aspectRatio,
          cropMode,
          captionTheme,
          renderSettings,
          normalizeAudio,
        },
      ].slice(-25)
    );
    setEditRedoStack([]);
  }, [
    startSec,
    endSec,
    aspectRatio,
    cropMode,
    captionTheme,
    renderSettings,
    normalizeAudio,
  ]);

  const applySnapshot = useCallback((snap: EditSnapshot) => {
    setStartSec(snap.startSec);
    setEndSec(snap.endSec);
    setAspectRatio(snap.aspectRatio);
    setCropMode(snap.cropMode);
    setCaptionTheme(snap.captionTheme);
    setRenderSettings(snap.renderSettings);
    setNormalizeAudio(snap.normalizeAudio);
  }, []);

  const handleUndoEdit = useCallback(() => {
    if (editUndoStack.length === 0) return;
    const prevSnap = editUndoStack[editUndoStack.length - 1];
    const curSnap: EditSnapshot = {
      startSec,
      endSec,
      aspectRatio,
      cropMode,
      captionTheme,
      renderSettings,
      normalizeAudio,
    };
    setEditUndoStack((s) => s.slice(0, -1));
    setEditRedoStack((r) => [...r, curSnap].slice(-25));
    applySnapshot(prevSnap);
  }, [
    editUndoStack,
    startSec,
    endSec,
    aspectRatio,
    cropMode,
    captionTheme,
    renderSettings,
    normalizeAudio,
    applySnapshot,
  ]);

  const handleRedoEdit = useCallback(() => {
    if (editRedoStack.length === 0) return;
    const nextSnap = editRedoStack[editRedoStack.length - 1];
    const curSnap: EditSnapshot = {
      startSec,
      endSec,
      aspectRatio,
      cropMode,
      captionTheme,
      renderSettings,
      normalizeAudio,
    };
    setEditRedoStack((r) => r.slice(0, -1));
    setEditUndoStack((s) => [...s, curSnap].slice(-25));
    applySnapshot(nextSnap);
  }, [
    editRedoStack,
    startSec,
    endSec,
    aspectRatio,
    cropMode,
    captionTheme,
    renderSettings,
    normalizeAudio,
    applySnapshot,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedoEdit();
        } else {
          handleUndoEdit();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoEdit, handleRedoEdit]);

  const handleRenderSettingsChange = (next: RenderSettings) => {
    captureUndoPoint();
    setRenderSettings(next);
    if (
      next.layoutMode !== renderSettings.layoutMode &&
      (next.layoutMode ?? "single") !== "single"
    ) {
      setPreviewMonitorMode("split");
    }
  };

  const handleAspectRatioChange = (nextRatio: AspectRatio) => {
    captureUndoPoint();
    setAspectRatio(nextRatio);
  };

  const handleCropModeChange = (nextCropMode: CropMode) => {
    captureUndoPoint();
    setCropMode(nextCropMode);
  };

  const handleCaptionThemeChange = (nextTheme: CaptionTheme) => {
    captureUndoPoint();
    setCaptionTheme(nextTheme);
  };

  const handleUndoStyle = handleUndoEdit;
  const [captionLanguage, setCaptionLanguage] = useState<TranscriptionLanguage>(
    (ALLOWED_TRANSCRIPTION_LANGUAGES as readonly string[]).includes(
      initialProject.transcriptionLanguage ?? ""
    )
      ? (initialProject.transcriptionLanguage as TranscriptionLanguage)
      : "auto"
  );
  const [generatingCaptions, setGeneratingCaptions] = useState(false);
  const [importingSubtitles, setImportingSubtitles] = useState(false);
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [batchRendering, setBatchRendering] = useState(false);
  const [renamingRenderId, setRenamingRenderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingProject, setRenamingProject] = useState(false);
  const [projectTitleDraft, setProjectTitleDraft] = useState(initialProject.title);
  const [savingProjectTitle, setSavingProjectTitle] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const totalDuration = useMemo(() => {
    if (sourceVideo?.durationSec && sourceVideo.durationSec > 0) {
      return sourceVideo.durationSec;
    }
    const maxSeg = transcript.reduce((m, s) => Math.max(m, s.endSec), endSec);
    return Math.max(10, maxSeg);
  }, [sourceVideo, transcript, endSec]);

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
        latestWorkflowRun: SerializedAgentWorkflowRun | null;
      };
      setProject(data.project);
      setSourceVideo(data.sourceVideo);
      setJobs(data.jobs);
      setTranscript(data.transcriptSegments);
      setCandidates(data.candidates);
      setRenders(data.renders);
      setWorkflowRun(data.latestWorkflowRun);

      if (data.candidates.length > 0) {
        const currentMatch = data.candidates.find((c) => c.id === selectedCandidateId);
        if (!currentMatch) {
          loadCandidateIntoEditor(data.candidates[0], data.transcriptSegments);
        } else if (currentMatch.edit?.captionSegments) {
          setCaptionCues(
            buildCuesForCandidate(
              currentMatch,
              data.transcriptSegments,
              currentMatch.edit.startSec,
              currentMatch.edit.endSec
            )
          );
        }
      }
    } catch {
      // Ignore transient refresh failure
    }
  }, [project.id, selectedCandidateId, loadCandidateIntoEditor]);

  const hasActiveJobs =
    jobs.some((j) => j.status === "QUEUED" || j.status === "PROCESSING") ||
    workflowRun?.status === "QUEUED" ||
    workflowRun?.status === "RUNNING" ||
    renders.some((r) => r.status === "QUEUED" || r.status === "PROCESSING");

  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(async () => {
      try {
        const res = await fetch(`/api/projects/${project.id}/agents`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          projectStatus?: SerializedProjectSummary["status"];
          uiStatusLabel?: SerializedProjectSummary["uiStatusLabel"];
          latestWorkflowRun: SerializedAgentWorkflowRun | null;
          jobs: SerializedProcessingJob[];
          agentRuntime: AgentRuntimeSummary;
        };
        if (data.projectStatus && data.uiStatusLabel) {
          setProject((prev) => ({
            ...prev,
            status: data.projectStatus!,
            uiStatusLabel: data.uiStatusLabel!,
          }));
        }
        setWorkflowRun(data.latestWorkflowRun);
        setJobs(data.jobs);
        setAgentRuntime(data.agentRuntime);

        const stillActive =
          data.jobs.some((j) => j.status === "QUEUED" || j.status === "PROCESSING") ||
          data.latestWorkflowRun?.status === "QUEUED" ||
          data.latestWorkflowRun?.status === "RUNNING";
        if (!stillActive) {
          await refreshFullProject();
        }
      } catch {
        // Ignore polling errors
      }
    }, 2000);
    return () => clearInterval(id);
  }, [hasActiveJobs, project.id, refreshFullProject]);

  const syncRange = (nextStart: number, nextEnd: number) => {
    const clampedStart = Math.max(0, Math.min(nextStart, totalDuration - 3));
    const clampedEnd = Math.min(totalDuration, Math.max(clampedStart + 3, nextEnd));
    setStartSec(Number(clampedStart.toFixed(2)));
    setEndSec(Number(clampedEnd.toFixed(2)));
    if (videoRef.current) {
      if (
        videoRef.current.currentTime < clampedStart ||
        videoRef.current.currentTime > clampedEnd
      ) {
        videoRef.current.currentTime = clampedStart;
      }
    }
  };

  const handleSeek = (sec: number) => {
    const clamped = Math.max(0, Math.min(totalDuration, sec));
    setPlayheadSec(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleTogglePlay = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < startSec || v.currentTime >= endSec - 0.1) {
        v.currentTime = startSec;
      }
      await v.play();
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    setPlayheadSec(v.currentTime);
    if (!v.paused && endSec > startSec && v.currentTime >= endSec) {
      if (loopRange) {
        v.currentTime = startSec;
      } else {
        v.pause();
        setIsPlaying(false);
      }
    }
  };

  const activeCue = useMemo(() => {
    return (
      captionCues.find((c) => playheadSec >= c.startSec && playheadSec <= c.endSec) ??
      null
    );
  }, [captionCues, playheadSec]);

  const isPlaceholderCaptions = useMemo(
    () => isPlaceholderTranscriptSegments(transcript),
    [transcript]
  );

  const handleAutoDetectStreamLayout = async () => {
    if (!sourceVideo || project.isDemoData) return;
    setDetectingLayout(true);
    setStreamLayoutNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/detect-layout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startSec,
          endSec,
          aspectRatio,
        }),
      });
      const data = (await res.json()) as {
        isStreamingLayout?: boolean;
        reason?: string;
        suggestedStreamLayout?: StreamLayoutConfig | null;
        suggestedBeatTimestampsSec?: number[];
        webcamRect?: StreamLayoutConfig["webcamRect"];
        gameplayRect?: StreamLayoutConfig["gameplayRect"];
        gameplayTrack?: StreamLayoutConfig["gameplayTrack"];
        webcamSide?: StreamLayoutConfig["webcamSide"];
        splitRatio?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Visual stream layout detection failed.");
      }
      const nextBeats =
        Array.isArray(data.suggestedBeatTimestampsSec) &&
        data.suggestedBeatTimestampsSec.length > 0
          ? data.suggestedBeatTimestampsSec
          : renderSettings.beatTimestampsSec;

      if (data.isStreamingLayout && data.suggestedStreamLayout) {
        setRenderSettings((prev) => ({
          ...prev,
          layoutMode: "stream_split",
          streamLayout: data.suggestedStreamLayout!,
          beatTimestampsSec: nextBeats,
          captionPosition:
            prev.captionPosition === "top" ? "bottom" : prev.captionPosition,
        }));
        setPreviewMonitorMode("split");
        setStreamLayoutNotice(
          data.reason ??
            "Detected streamer webcam + gameplay layout; enabled 9:16 split preview."
        );
      } else {
        setRenderSettings((prev) => ({
          ...prev,
          streamLayout: data.suggestedStreamLayout ?? prev.streamLayout,
          beatTimestampsSec: nextBeats,
        }));
        setStreamLayoutNotice(
          data.reason ??
            "No persistent side webcam detected automatically; you can still enable Stream Split or Subject Focus manually."
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to detect stream layout."
      );
    } finally {
      setDetectingLayout(false);
    }
  };

  const handleGenerateCaptions = async () => {
    setGeneratingCaptions(true);
    setCaptionError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/captions/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: captionLanguage }),
      });
      const data = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to generate speech captions.");
      }
      setNotice("Speech transcription job queued! Captions will sync automatically when finished.");
      await refreshFullProject();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Caption generation failed.";
      setCaptionError(msg);
      setRightTab("transcript");
    } finally {
      setGeneratingCaptions(false);
    }
  };

  const handleImportSubtitleFile = async (file: File | null) => {
    if (!file) return;
    setImportingSubtitles(true);
    setCaptionError(null);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.append("subtitle", file);
      form.append("language", captionLanguage);
      const res = await fetch(`/api/projects/${project.id}/captions/generate`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as {
        segmentCount?: number;
        transcriptSegments?: SerializedTranscriptSegment[];
        error?: string;
      };
      if (!res.ok || !data.transcriptSegments) {
        throw new Error(data.error ?? "Failed to import subtitle file.");
      }
      setTranscript(data.transcriptSegments);
      setCaptionCues(
        data.transcriptSegments
          .filter((s) => s.endSec > startSec && s.startSec < endSec)
          .map((s, idx) => ({
            id: `cue-${idx + 1}`,
            startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
            endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
            text: s.text,
          }))
      );
      setNotice(
        `Imported ${data.segmentCount ?? data.transcriptSegments.length} real caption segment(s) from ${file.name}.`
      );
      await refreshFullProject();
    } catch (err) {
      setCaptionError(
        err instanceof Error ? err.message : "Failed to import subtitle file."
      );
    } finally {
      setImportingSubtitles(false);
    }
  };

  const effectiveAspectRatio = useMemo<AspectRatio>(
    () =>
      previewSuggestion && !previewCompareOriginal && previewSuggestion.patch.aspectRatio
        ? previewSuggestion.patch.aspectRatio
        : aspectRatio,
    [previewSuggestion, previewCompareOriginal, aspectRatio]
  );

  const effectiveCropMode = useMemo<CropMode>(
    () =>
      previewSuggestion && !previewCompareOriginal && previewSuggestion.patch.cropMode
        ? previewSuggestion.patch.cropMode
        : cropMode,
    [previewSuggestion, previewCompareOriginal, cropMode]
  );

  const effectiveCaptionTheme = useMemo<CaptionTheme>(
    () =>
      previewSuggestion && !previewCompareOriginal && previewSuggestion.patch.captionTheme
        ? previewSuggestion.patch.captionTheme
        : captionTheme,
    [previewSuggestion, previewCompareOriginal, captionTheme]
  );

  const effectiveRenderSettings = useMemo<RenderSettings>(
    () =>
      previewSuggestion &&
      !previewCompareOriginal &&
      previewSuggestion.patch.renderSettings
        ? { ...renderSettings, ...previewSuggestion.patch.renderSettings }
        : renderSettings,
    [previewSuggestion, previewCompareOriginal, renderSettings]
  );

  const overlayBoxStyle = useMemo(() => {
    const srcW = sourceVideo?.width ?? 1280;
    const srcH = sourceVideo?.height ?? 720;
    const srcAspect = srcW / srcH;
    const targetAspect = resolveAspectRatioDimensions(effectiveAspectRatio, {
      width: effectiveRenderSettings.customAspectWidth,
      height: effectiveRenderSettings.customAspectHeight,
    }).ratio;

    if (effectiveCropMode === "CUSTOM") {
      return {
        left: `${(customX * 100).toFixed(2)}%`,
        top: `${(customY * 100).toFixed(2)}%`,
        width: `${(customWidth * 100).toFixed(2)}%`,
        height: `${(customHeight * 100).toFixed(2)}%`,
      };
    }

    if (srcAspect >= targetAspect) {
      const widthPct = Math.min(100, (targetAspect / srcAspect) * 100);
      const leftPct =
        effectiveCropMode === "LEFT"
          ? 0
          : effectiveCropMode === "RIGHT"
            ? Math.max(0, 100 - widthPct)
            : Math.max(0, (100 - widthPct) / 2);
      return {
        left: `${leftPct.toFixed(2)}%`,
        top: "0%",
        width: `${widthPct.toFixed(2)}%`,
        height: "100%",
      };
    }

    const heightPct = Math.min(100, (srcAspect / targetAspect) * 100);
    return {
      left: "0%",
      top: `${((100 - heightPct) / 2).toFixed(2)}%`,
      width: "100%",
      height: `${heightPct.toFixed(2)}%`,
    };
  }, [
    sourceVideo,
    effectiveAspectRatio,
    effectiveCropMode,
    effectiveRenderSettings.customAspectWidth,
    effectiveRenderSettings.customAspectHeight,
    customX,
    customY,
    customWidth,
    customHeight,
  ]);

  const buildEditPayload = () => ({
    startSec,
    endSec,
    titleText: titleText.trim() || selectedCandidate?.title || "Clip",
    captionTheme,
    cropMode,
    aspectRatio,
    customCropX: cropMode === "CUSTOM" ? customX : null,
    customCropY: cropMode === "CUSTOM" ? customY : null,
    customCropWidth: cropMode === "CUSTOM" ? customWidth : null,
    customCropHeight: cropMode === "CUSTOM" ? customHeight : null,
    normalizeAudio,
    renderSettings,
    captionSegments: captionCues.map((c) => ({
      ...c,
      text: c.text.trim() || "...",
    })),
  });

  const handleStartAgents = async () => {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/agents/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          editingInstructions: briefInstructions,
          targetPlatform: briefPlatform,
          outputAspectRatio: briefAspect,
          editingStyle: briefStyle,
          desiredClipCount: briefClipCount,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Failed to start AI agents.");
      setRightTab("agents");
      setEditingBriefOpen(false);
      setNotice("AI agent workflow queued.");
      await refreshFullProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start agents.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleCancelAgents = async () => {
    setBusyAction(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/agents/cancel`, {
        method: "POST",
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? "Cancel failed.");
      }
      await refreshFullProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancel failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setBusyAction(true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/retry`, { method: "POST" });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Retry failed.");
      await refreshFullProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Retry failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveEdits = async () => {
    if (!selectedCandidate) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildEditPayload()),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
        warnings?: string[];
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Failed to save edits.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
      setNotice(
        data.warnings?.length ? `Saved (${data.warnings[0]})` : "Clip edits saved."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const handleApproveStatus = async (
    candidateId: string,
    status: "PROPOSED" | "APPROVED" | "REJECTED"
  ) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ candidateStatus: status }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Status update failed.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === candidateId ? data.candidate! : c))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setSaving(false);
    }
  };

  const handleAutoReframe = async (mode: ReframeMode) => {
    if (!selectedCandidate || project.isDemoData) return;
    captureUndoPoint();
    setIsReframing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}/reframe`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reframeMode: mode,
            aspectRatio,
            customAspectWidth: renderSettings.customAspectWidth,
            customAspectHeight: renderSettings.customAspectHeight,
          }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        detection?: { reason?: string };
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Auto-Reframe failed.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
      if (data.candidate.edit?.renderSettings) {
        setRenderSettings(data.candidate.edit.renderSettings);
      }
      if (data.candidate.edit?.cropMode) {
        setCropMode(data.candidate.edit.cropMode);
      }
      setNotice(data.detection?.reason ?? `Auto-reframed clip using ${mode}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto-Reframe failed.");
    } finally {
      setIsReframing(false);
    }
  };

  const handleBatchApplyFraming = async (
    candidateIds: string[],
    overrides?: { showCaptionBackground?: boolean }
  ) => {
    if (candidateIds.length === 0) return;
    setIsBatchApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/batch-framing`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            candidateIds,
            aspectRatio,
            customAspectWidth: renderSettings.customAspectWidth,
            customAspectHeight: renderSettings.customAspectHeight,
            layoutMode: renderSettings.layoutMode,
            cropZoom: renderSettings.cropZoom,
            cropPanX: renderSettings.cropPanX,
            cropPanY: renderSettings.cropPanY,
            reframeMode: renderSettings.reframeMode,
            ...(overrides?.showCaptionBackground !== undefined
              ? { showCaptionBackground: overrides.showCaptionBackground }
              : {}),
          }),
        }
      );
      const data = (await res.json()) as {
        updatedCount?: number;
        candidates?: SerializedClipCandidate[];
        error?: string;
      };
      if (!res.ok || !data.candidates) {
        throw new Error(data.error ?? "Batch apply failed.");
      }
      const mapById = new Map(data.candidates.map((c) => [c.id, c]));
      setCandidates((prev) => prev.map((c) => mapById.get(c.id) ?? c));
      setNotice(`Applied framing to ${data.updatedCount ?? data.candidates.length} clip(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch apply failed.");
    } finally {
      setIsBatchApplying(false);
    }
  };

  const handleRegenerateSuggestions = async () => {
    if (!selectedCandidate) return;
    setIsRegeneratingSuggestions(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}/suggestions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "generate" }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Failed to review clip.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI review failed.");
    } finally {
      setIsRegeneratingSuggestions(false);
    }
  };

  const handleApplySuggestion = async (suggestion: CreativeSuggestion) => {
    if (!selectedCandidate) return;
    captureUndoPoint();
    setBusySuggestionId(suggestion.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}/suggestions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "apply", suggestionId: suggestion.id }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Failed to apply suggestion.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
      if (data.candidate.edit) {
        setStartSec(data.candidate.edit.startSec);
        setEndSec(data.candidate.edit.endSec);
        setAspectRatio(normalizeAspect(data.candidate.edit.aspectRatio));
        setCropMode(data.candidate.edit.cropMode);
        setCaptionTheme(data.candidate.edit.captionTheme);
        setRenderSettings(data.candidate.edit.renderSettings);
      }
      setPreviewSuggestion(null);
      setPreviewCompareOriginal(false);
      setNotice(`Applied AI suggestion: ${suggestion.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply suggestion.");
    } finally {
      setBusySuggestionId(null);
    }
  };

  const handleDismissSuggestion = async (suggestionId: string) => {
    if (!selectedCandidate) return;
    setBusySuggestionId(suggestionId);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}/suggestions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "dismiss", suggestionId }),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Dismiss failed.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
      if (previewSuggestion?.id === suggestionId) {
        setPreviewSuggestion(null);
        setPreviewCompareOriginal(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Dismiss failed.");
    } finally {
      setBusySuggestionId(null);
    }
  };

  const handleGenerateSocialCaptions = async (params: {
    platform: SocialPlatform;
    styles: SocialCaptionStyle[];
    includeEmojis: boolean;
    count: number;
  }) => {
    if (!selectedCandidate) return;
    setIsGeneratingSocial(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${selectedCandidate.id}/social-captions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(params),
        }
      );
      const data = (await res.json()) as {
        candidate?: SerializedClipCandidate;
        error?: string;
      };
      if (!res.ok || !data.candidate) {
        throw new Error(data.error ?? "Failed to generate social captions.");
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Social caption error.");
    } finally {
      setIsGeneratingSocial(false);
    }
  };

  const handleSaveSocialEdit = async (itemId: string, editedCaption: string) => {
    if (!selectedCandidate) return;
    const res = await fetch(
      `/api/projects/${project.id}/candidates/${selectedCandidate.id}/social-captions`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, editedCaption }),
      }
    );
    const data = (await res.json()) as {
      candidate?: SerializedClipCandidate;
      error?: string;
    };
    if (!res.ok || !data.candidate) {
      setError(data.error ?? "Failed to save edited social caption.");
      return;
    }
    setCandidates((prev) =>
      prev.map((c) => (c.id === selectedCandidate.id ? data.candidate! : c))
    );
  };

  const handleRenderClip = async (force = false, targetCandId?: string) => {
    const cid = targetCandId ?? selectedCandidate?.id;
    if (!cid) return;
    setRendering(true);
    setError(null);
    setNotice(null);
    try {
      const body =
        !targetCandId && selectedCandidate?.id === cid
          ? { edit: buildEditPayload(), force }
          : { force };
      const res = await fetch(
        `/api/projects/${project.id}/candidates/${cid}/render`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      const data = (await res.json()) as {
        reused?: boolean;
        renderOutput?: SerializedRenderOutput;
        error?: string;
      };
      if (!res.ok || !data.renderOutput) {
        throw new Error(data.error ?? "Failed to queue render.");
      }
      setRenders((prev) => {
        const rest = prev.filter((r) => r.id !== data.renderOutput!.id);
        return [data.renderOutput!, ...rest];
      });
      setLeftTab("renders");
      setNotice(
        data.reused
          ? "Matching render already exists or is processing."
          : "FFmpeg render queued! Post-render Quality Control will verify the MP4."
      );
      await refreshFullProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Render failed.");
    } finally {
      setRendering(false);
    }
  };

  const handleRenderAllApproved = async () => {
    setBatchRendering(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/renders/batch`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        queuedCount?: number;
        reusedCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Batch render failed.");
      setLeftTab("renders");
      setNotice(
        `Queued ${data.queuedCount ?? 0} render(s) (${data.reusedCount ?? 0} already ready).`
      );
      await refreshFullProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch render failed.");
    } finally {
      setBatchRendering(false);
    }
  };

  const handleRenameProject = async () => {
    const trimmed = projectTitleDraft.trim();
    if (trimmed.length < 2) {
      setError("Project title must be at least 2 characters.");
      return;
    }
    setSavingProjectTitle(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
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
      setProject(data.project);
      setRenamingProject(false);
      setNotice("Project title updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename project.");
    } finally {
      setSavingProjectTitle(false);
    }
  };

  const handleRenameRender = async (renderId: string) => {
    if (!renameDraft.trim()) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/renders/${renderId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: renameDraft.trim() }),
        }
      );
      const data = (await res.json()) as {
        renderOutput?: SerializedRenderOutput;
        error?: string;
      };
      if (!res.ok || !data.renderOutput) {
        throw new Error(data.error ?? "Rename failed.");
      }
      setRenders((prev) =>
        prev.map((r) => (r.id === renderId ? data.renderOutput! : r))
      );
      setRenamingRenderId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rename failed.");
    }
  };

  const handleDeleteRender = async (renderId: string) => {
    if (!window.confirm("Delete this rendered video file? The project and edit settings remain.")) {
      return;
    }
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
      if (previewRenderId === renderId) setPreviewRenderId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const filteredTranscript = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return transcript;
    return transcript.filter(
      (s) =>
        s.text.toLowerCase().includes(q) ||
        (s.speaker && s.speaker.toLowerCase().includes(q))
    );
  }, [transcript, transcriptQuery]);

  const activePreviewRender = useMemo(
    () => renders.find((r) => r.id === previewRenderId) ?? null,
    [renders, previewRenderId]
  );

  const agentTasks: SerializedAgentTask[] = workflowRun?.tasks ?? [];
  const approvedCount = candidates.filter(
    (c) => c.status === "APPROVED" || c.status === "RENDERED"
  ).length;

  return (
    <div className="space-y-4">
      {/* Studio Header Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Studio Dashboard
            </Link>
            <div className="flex flex-wrap items-center gap-2.5">
              {renamingProject ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    aria-label="Project title"
                    value={projectTitleDraft}
                    onChange={(e) => setProjectTitleDraft(e.target.value)}
                    maxLength={120}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm font-semibold text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={savingProjectTitle}
                    onClick={handleRenameProject}
                    className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingProject(false);
                      setProjectTitleDraft(project.title);
                    }}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <h1 className="truncate text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {project.title}
                  </h1>
                  {!project.isDemoData && (
                    <button
                      type="button"
                      aria-label="Rename project"
                      onClick={() => {
                        setProjectTitleDraft(project.title);
                        setRenamingProject(true);
                      }}
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-500 dark:hover:bg-slate-800"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
              <StatusBadge label={project.uiStatusLabel} />
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {project.outputAspectRatio} · {project.targetPlatform.toUpperCase()}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!project.isDemoData && sourceVideo && (
              <button
                type="button"
                onClick={() => setEditingBriefOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                Editing Brief
              </button>
            )}

            {!project.isDemoData && transcript.length > 0 && (
              <button
                type="button"
                disabled={busyAction || hasActiveJobs}
                onClick={handleStartAgents}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-300"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", hasActiveJobs && "animate-spin")} />
                Run AI Agents
              </button>
            )}

            {!project.isDemoData && sourceVideo && approvedCount > 0 && (
              <button
                type="button"
                disabled={batchRendering}
                onClick={handleRenderAllApproved}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50"
              >
                {batchRendering ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Film className="h-3.5 w-3.5" />
                )}
                Render Approved ({approvedCount})
              </button>
            )}

            <Link
              href={`/projects/${project.id}/renders`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <Film className="h-3.5 w-3.5" />
              Exports ({renders.length})
            </Link>
          </div>
        </div>

        {/* Collapsible Editing Instructions & Style Drawer */}
        {editingBriefOpen && (
          <div className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Editing Instructions for AI Agents
              </label>
              <textarea
                rows={2}
                value={briefInstructions}
                onChange={(e) => setBriefInstructions(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div className="grid gap-2 sm:grid-cols-5">
              <select
                value={briefPlatform}
                onChange={(e) => setBriefPlatform(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="tiktok">TikTok</option>
                <option value="reels">Reels</option>
                <option value="shorts">YT Shorts</option>
                <option value="linkedin">LinkedIn</option>
                <option value="youtube">YouTube</option>
              </select>
              <select
                value={briefAspect}
                onChange={(e) => setBriefAspect(e.target.value as AspectRatio)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="9:16">9:16 Vertical</option>
                <option value="4:5">4:5 Portrait</option>
                <option value="1:1">1:1 Square</option>
                <option value="16:9">16:9 Wide</option>
              </select>
              <select
                value={briefStyle}
                onChange={(e) => setBriefStyle(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="dynamic">Dynamic</option>
                <option value="viral_reaction">Viral Reaction (60fps Ref)</option>
                <option value="streamer_split">Streamer Split Pro</option>
                <option value="subject_spotlight">Subject Spotlight</option>
                <option value="podcast">Podcast</option>
                <option value="educational">Educational</option>
                <option value="clean">Clean</option>
                <option value="cinematic">Cinematic</option>
              </select>
              <input
                type="number"
                min={1}
                max={12}
                value={briefClipCount}
                onChange={(e) => setBriefClipCount(Number(e.target.value) || 5)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
              <button
                type="button"
                disabled={busyAction || transcript.length === 0}
                onClick={handleStartAgents}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Re-plan & Generate
              </button>
            </div>
          </div>
        )}
      </div>

      {project.isDemoData && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <span>
            Sample Demo Project (Metadata Only). Create a <Link href="/projects/new" className="font-semibold underline">New Project</Link> with a real video file to run full FFmpeg extraction, 6-agent orchestration, and MP4 rendering.
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <Check className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {!project.isDemoData && sourceVideo && isPlaceholderCaptions && (
        <div
          data-testid="placeholder-captions-warning"
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                Placeholder Captions Active (No Speech-to-Text ASR Configured)
              </div>
              <p className="text-[11px] opacity-90">
                {transcriptRuntime?.guidance ??
                  "Transcript currently shows FFmpeg dev-local activity windows, not spoken dialogue. Configure GEMINI_API_KEY / OPENAI_API_KEY in .env or import an .srt/.vtt file for accurate captions."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {transcriptRuntime?.configuredProvider === "whisper-local" &&
              !transcriptRuntime.realAsrConfigured && (
                <button
                  type="button"
                  disabled={downloadingWhisperModel}
                  onClick={async () => {
                    setDownloadingWhisperModel(true);
                    setError(null);
                    try {
                      const res = await fetch("/api/whisper/models/download", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ modelId: "base", setActive: true }),
                      });
                      const data = (await res.json()) as { error?: string };
                      if (!res.ok) {
                        throw new Error(
                          data.error ?? "Failed to download offline Whisper model."
                        );
                      }
                      setTranscriptRuntime((prev) =>
                        prev
                          ? {
                              ...prev,
                              realAsrConfigured: true,
                              activeLabel: "Whisper Local (base)",
                              missingEnvVars: [],
                              guidance:
                                "Offline Whisper ASR (base) is ready with zero API keys required.",
                            }
                          : prev
                      );
                      setNotice(
                        "Offline Whisper voice model (base) downloaded. Click Generate Captions to transcribe speech."
                      );
                    } catch (err) {
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Failed to download offline voice model."
                      );
                    } finally {
                      setDownloadingWhisperModel(false);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {downloadingWhisperModel ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {downloadingWhisperModel
                    ? "Downloading Voice Model…"
                    : "Download Offline Voice Model"}
                </button>
              )}
            <button
              type="button"
              onClick={() => setRightTab("transcript")}
              className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold hover:bg-amber-500/25"
            >
              Fix Captions / Import .srt
            </button>
          </div>
        </div>
      )}

      {/* Upload prompt if draft project has no media */}
      {!sourceVideo && !project.isDemoData && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
          <h2 className="mb-1 text-base font-bold text-slate-900 dark:text-white">
            Attach Source Video to Start AI Studio
          </h2>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            Upload your video or provide a supported direct creator media URL.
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

      {/* Main 3-Column NLE Studio */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* LEFT PANEL: Clip Results & Rendered Outputs */}
        <aside className="space-y-3 lg:col-span-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setLeftTab("clips")}
                className={cn(
                  "rounded-lg py-1.5 text-xs font-semibold transition",
                  leftTab === "clips"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                Clips ({candidates.length})
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("renders")}
                className={cn(
                  "rounded-lg py-1.5 text-xs font-semibold transition",
                  leftTab === "renders"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                Renders ({renders.length})
              </button>
            </div>

            {leftTab === "clips" ? (
              <div className="max-h-[680px] space-y-2.5 overflow-y-auto pr-1">
                {candidates.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    {hasActiveJobs
                      ? "AI agents are analyzing transcript and building clip candidates..."
                      : "No clips yet. Run AI Agents to generate clip proposals."}
                  </div>
                ) : (
                  candidates.map((cand) => {
                    const isSelected = cand.id === selectedCandidate?.id;
                    return (
                      <div
                        key={cand.id}
                        onClick={() => {
                          loadCandidateIntoEditor(cand, transcript);
                          setRightTab("properties");
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            loadCandidateIntoEditor(cand, transcript);
                          }
                        }}
                        className={cn(
                          "cursor-pointer rounded-xl border p-2.5 text-xs transition",
                          isSelected
                            ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500"
                            : "border-slate-200 bg-slate-50/60 hover:border-indigo-400/50 dark:border-slate-800 dark:bg-slate-900/50"
                        )}
                      >
                        <div className="flex gap-2.5">
                          <div className="flex h-14 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-950">
                            {cand.thumbnailUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={cand.thumbnailUrl}
                                alt={cand.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <Scissors className="h-4 w-4 text-slate-500" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono text-[10px] font-bold text-indigo-500">
                                {cand.rank ? `#${cand.rank} · ` : ""}
                                {cand.score}/100
                              </span>
                              <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                {cand.edit?.aspectRatio ?? cand.suggestedAspectRatio}
                              </span>
                            </div>
                            <div className="mt-0.5 line-clamp-2 font-semibold text-slate-900 dark:text-white">
                              {cand.title}
                            </div>
                            <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
                              <span>
                                {formatTimecode(cand.startSec)} ({cand.durationSec.toFixed(0)}s)
                              </span>
                              <span
                                className={cn(
                                  "font-semibold",
                                  cand.status === "RENDERED"
                                    ? "text-emerald-500"
                                    : cand.status === "APPROVED"
                                      ? "text-sky-500"
                                      : cand.status === "REJECTED"
                                        ? "text-slate-400"
                                        : "text-amber-500"
                                )}
                              >
                                {cand.status}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div
                          className="mt-2 flex items-center justify-between gap-1 border-t border-slate-200/70 pt-2 dark:border-slate-800"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                handleApproveStatus(
                                  cand.id,
                                  cand.status === "APPROVED" ? "PROPOSED" : "APPROVED"
                                )
                              }
                              className={cn(
                                "rounded px-2 py-0.5 text-[10px] font-semibold",
                                cand.status === "APPROVED"
                                  ? "bg-emerald-500/20 text-emerald-500"
                                  : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              )}
                            >
                              {cand.status === "APPROVED" ? "Approved" : "Approve"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleApproveStatus(
                                  cand.id,
                                  cand.status === "REJECTED" ? "PROPOSED" : "REJECTED"
                                )
                              }
                              className="rounded bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                            >
                              <X className="inline h-3 w-3" />
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={project.isDemoData || !sourceVideo || rendering}
                            onClick={() => handleRenderClip(false, cand.id)}
                            className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                          >
                            Render
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="max-h-[680px] space-y-2.5 overflow-y-auto pr-1">
                {renders.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    Approve and render a clip to preview & download finished MP4s here.
                  </div>
                ) : (
                  renders.map((r) => (
                    <div
                      key={r.id}
                      className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {renamingRenderId === r.id ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                className="w-full rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                              />
                              <button
                                type="button"
                                onClick={() => handleRenameRender(r.id)}
                                className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white"
                              >
                                Save
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-semibold text-slate-900 dark:text-white">
                                {r.title ?? r.candidateTitle ?? "Clip Export"}
                              </span>
                              <button
                                type="button"
                                aria-label="Rename render"
                                onClick={() => {
                                  setRenamingRenderId(r.id);
                                  setRenameDraft(
                                    r.title ?? r.candidateTitle ?? "Clip Export"
                                  );
                                }}
                                className="text-slate-400 hover:text-indigo-500"
                              >
                                <Edit3 className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                          <div className="mt-0.5 text-[10px] text-slate-500">
                            {r.aspectRatio} · {r.captionTheme} ·{" "}
                            {formatBytes(r.fileSizeBytes)}
                          </div>
                        </div>
                        <StatusBadge label={r.uiStatusLabel} />
                      </div>

                      {r.qcStatus && (
                        <div
                          className={cn(
                            "flex items-center gap-1 text-[10px]",
                            r.qcStatus === "PASSED"
                              ? "text-emerald-500"
                              : r.qcStatus === "FAILED" || r.qcStatus === "ERROR"
                                ? "text-rose-500"
                                : "text-amber-500"
                          )}
                        >
                          {r.qcStatus === "FAILED" || r.qcStatus === "ERROR" ? (
                            <AlertCircle className="h-3 w-3" />
                          ) : (
                            <ShieldCheck className="h-3 w-3" />
                          )}
                          <span>QC {r.qcStatus}</span>
                        </div>
                      )}

                      {r.errorMessage && (
                        <div className="rounded bg-rose-500/10 p-1.5 text-[10px] text-rose-500">
                          {r.errorMessage}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                        <div className="flex items-center gap-1">
                          {r.status === "SUCCEEDED" && r.previewUrl && (
                            <button
                              type="button"
                              onClick={() => setPreviewRenderId(r.id)}
                              className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                            >
                              <Play className="h-3 w-3" />
                              Preview
                            </button>
                          )}
                          {r.status === "SUCCEEDED" && r.downloadUrl && (
                            <>
                              {isDesktop && (
                                <>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const desktop = window.clipforgeDesktop;
                                      if (!desktop?.isDesktop || !r.downloadUrl) {
                                        return;
                                      }
                                      const name = `${(r.title ?? r.candidateTitle ?? `clip-${r.id.slice(-6)}`).replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")}.mp4`;
                                      const dlg = await desktop.saveFileDialog({
                                        defaultName: name,
                                        filters: [
                                          { name: "MP4 Video", extensions: ["mp4"] },
                                        ],
                                      });
                                      if (dlg.canceled || !dlg.filePath) return;
                                      const dl = await desktop.downloadToFile({
                                        url: r.downloadUrl,
                                        targetPath: dlg.filePath,
                                      });
                                      if (dl.ok) {
                                        setSavedRenderPaths((prev) => ({
                                          ...prev,
                                          [r.id]: dlg.filePath!,
                                        }));
                                        setNotice(`Saved clip to ${dlg.filePath}`);
                                      } else {
                                        setError(dl.error ?? "Save As failed.");
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-indigo-500"
                                  >
                                    <Save className="h-3 w-3" />
                                    Save As…
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const desktop = window.clipforgeDesktop;
                                      if (!desktop?.isDesktop) return;
                                      const target =
                                        savedRenderPaths[r.id] ||
                                        (await desktop.getAppInfo()).defaultExportDir;
                                      await desktop.revealInExplorer(target);
                                    }}
                                    title="Show in File Explorer"
                                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                  >
                                    <FolderOpen className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                              <a
                                href={r.downloadUrl}
                                download
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                              >
                                <Download className="h-3 w-3" />
                                MP4
                              </a>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleRenderClip(true, r.candidateId)}
                            title="Render another version"
                            className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] dark:border-slate-700"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRender(r.id)}
                            title="Delete render"
                            className="rounded p-1 text-slate-400 hover:text-rose-500"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </aside>

        {/* CENTER WORKSPACE: Video Preview Monitor + Interactive Timeline */}
        <section className="space-y-4 lg:col-span-5">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 shadow-lg dark:border-slate-800">
            {activePreviewRender && activePreviewRender.previewUrl ? (
              <div className="space-y-2 p-3">
                <div className="flex items-center justify-between text-xs text-slate-200">
                  <span className="font-semibold">
                    Rendered Output Preview: {activePreviewRender.title ?? "Clip"} (
                    {activePreviewRender.width}×{activePreviewRender.height})
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreviewRenderId(null)}
                    className="rounded bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-slate-700"
                  >
                    Back to Source Edit Preview
                  </button>
                </div>
                <div className="flex aspect-video items-center justify-center rounded-xl bg-black">
                  <video
                    src={activePreviewRender.previewUrl}
                    controls
                    playsInline
                    className="max-h-[420px] w-auto rounded-lg"
                  />
                </div>
              </div>
            ) : (
              <>
                {sourceVideo?.playbackUrl && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-emerald-300">
                        {(effectiveRenderSettings.layoutMode ?? "single") === "stream_split"
                          ? "Stream Split Layout Active"
                          : (effectiveRenderSettings.layoutMode ?? "single") ===
                              "subject_focus"
                            ? "Subject Focus Tracking Active"
                            : (effectiveRenderSettings.layoutMode ?? "single") ===
                                "blur_backdrop"
                              ? "Blur Backdrop Layout Active"
                              : `${effectiveAspectRatio} Studio Framing`}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="undo-edit-btn"
                          disabled={editUndoStack.length === 0}
                          onClick={handleUndoEdit}
                          title="Undo framing or style edit (Ctrl+Z)"
                          className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:text-white disabled:opacity-40"
                        >
                          <Undo2 className="h-3 w-3" /> Undo
                        </button>
                        <button
                          type="button"
                          data-testid="redo-edit-btn"
                          disabled={editRedoStack.length === 0}
                          onClick={handleRedoEdit}
                          title="Redo edit (Ctrl+Shift+Z)"
                          className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:text-white disabled:opacity-40"
                        >
                          <Redo2 className="h-3 w-3" /> Redo
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 rounded-lg bg-slate-950 p-0.5">
                      <button
                        type="button"
                        onClick={() => setPreviewMonitorMode("split")}
                        className={cn(
                          "rounded-md px-2 py-0.5 text-[10px] font-semibold",
                          previewMonitorMode === "split"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-400 hover:text-white"
                        )}
                      >
                        {(effectiveRenderSettings.layoutMode ?? "single") === "stream_split"
                          ? `${effectiveAspectRatio} Split Preview`
                          : `${effectiveAspectRatio} Live Preview`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewMonitorMode("source")}
                        className={cn(
                          "rounded-md px-2 py-0.5 text-[10px] font-semibold",
                          previewMonitorMode === "source"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-400 hover:text-white"
                        )}
                      >
                        Source Regions
                      </button>
                    </div>
                  </div>
                )}

                {previewSuggestion && (
                  <div
                    data-testid="suggestion-preview-banner"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-950/60 px-3 py-2 text-[11px] text-amber-100"
                  >
                    <span className="flex items-center gap-1.5 font-medium">
                      <Eye className="h-3.5 w-3.5 text-amber-400" />
                      Previewing AI Suggestion ({previewCompareOriginal ? "Before" : "After"}):{" "}
                      <strong>{previewSuggestion.title}</strong>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="toggle-before-after-btn"
                        onClick={() => setPreviewCompareOriginal((v) => !v)}
                        className="rounded border border-amber-400/50 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-slate-800"
                      >
                        Show {previewCompareOriginal ? "After" : "Before"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleApplySuggestion(previewSuggestion)}
                        className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
                      >
                        Apply Change
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewSuggestion(null);
                          setPreviewCompareOriginal(false);
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="relative mx-auto flex min-h-[260px] w-full items-center justify-center bg-black p-2">
                  {sourceVideo?.playbackUrl ? (
                    (() => {
                      const activeLayout = effectiveRenderSettings.layoutMode ?? "single";
                      const sl = effectiveRenderSettings.streamLayout;
                      const showSplitCanvas = previewMonitorMode === "split";
                      const relClipSec = Math.max(0, playheadSec - startSec);
                      const dynamicGameX = sl
                        ? interpolateGameplayX(sl, relClipSec)
                        : 0.25;
                      const activeSubjectBox = findNearestSubjectBox(sl, relClipSec);

                      return (
                        <div
                          className={cn(
                            "relative w-full",
                            showSplitCanvas ? "flex flex-col items-center" : "aspect-video"
                          )}
                        >
                          <video
                            ref={videoRef}
                            src={sourceVideo.playbackUrl}
                            preload="metadata"
                            playsInline
                            onLoadedMetadata={() => {
                              if (videoRef.current) {
                                videoRef.current.currentTime = startSec;
                              }
                            }}
                            onTimeUpdate={handleTimeUpdate}
                            onPlay={() => setIsPlaying(true)}
                            onPause={() => setIsPlaying(false)}
                            className={cn(
                              showSplitCanvas
                                ? "pointer-events-none absolute inset-0 h-full w-full opacity-0"
                                : "h-full w-full object-contain"
                            )}
                          />

                          {showSplitCanvas ? (
                            <div className="w-full max-w-md py-1">
                              <InteractiveCropStage
                                videoRef={videoRef}
                                sourceWidth={sourceVideo.width ?? 1280}
                                sourceHeight={sourceVideo.height ?? 720}
                                aspectRatio={effectiveAspectRatio}
                                cropMode={effectiveCropMode}
                                customCrop={{
                                  x: customX,
                                  y: customY,
                                  w: customWidth,
                                  h: customHeight,
                                }}
                                streamLayout={sl ?? null}
                                playheadSec={playheadSec}
                                clipStartSec={startSec}
                                isPlaying={isPlaying}
                                activeCue={activeCue}
                                captionTheme={effectiveCaptionTheme}
                                renderSettings={effectiveRenderSettings}
                                isReframing={isReframing}
                                isBatchApplying={isBatchApplying}
                                batchTargets={candidates
                                  .filter((c) => c.id !== selectedCandidate?.id)
                                  .map((c) => ({
                                    id: c.id,
                                    title: c.edit?.titleText ?? c.title,
                                    aspectRatio:
                                      c.edit?.aspectRatio ?? c.suggestedAspectRatio,
                                  }))}
                                onAspectRatioChange={handleAspectRatioChange}
                                onUpdateSettings={(patch) =>
                                  handleRenderSettingsChange({
                                    ...renderSettings,
                                    ...patch,
                                  })
                                }
                                onAutoReframe={handleAutoReframe}
                                onBatchApplyFraming={handleBatchApplyFraming}
                              />
                            </div>
                          ) : (activeLayout === "stream_split" ||
                              activeLayout === "subject_focus") &&
                            sl ? (
                            <div className="pointer-events-none absolute inset-0">
                              {/* Webcam Region Overlay */}
                              {activeLayout === "stream_split" && (
                                <div
                                  data-testid="source-webcam-overlay"
                                  style={{
                                    left: `${(sl.webcamRect.x * 100).toFixed(2)}%`,
                                    top: `${(sl.webcamRect.y * 100).toFixed(2)}%`,
                                    width: `${(sl.webcamRect.width * 100).toFixed(2)}%`,
                                    height: `${(sl.webcamRect.height * 100).toFixed(2)}%`,
                                  }}
                                  className="absolute border-2 border-emerald-400 bg-emerald-500/10"
                                >
                                  <span className="inline-block bg-emerald-600/90 px-1 py-0.5 text-[9px] font-bold uppercase text-white">
                                    Webcam → Top
                                  </span>
                                </div>
                              )}

                              {/* Detected Primary Subject Bounding Box */}
                              {activeSubjectBox && (
                                <div
                                  data-testid="source-subject-overlay"
                                  style={{
                                    left: `${(activeSubjectBox.x * 100).toFixed(2)}%`,
                                    top: `${(activeSubjectBox.y * 100).toFixed(2)}%`,
                                    width: `${(activeSubjectBox.width * 100).toFixed(2)}%`,
                                    height: `${(activeSubjectBox.height * 100).toFixed(2)}%`,
                                  }}
                                  className="absolute border-2 border-dashed border-amber-400 bg-amber-400/10 transition-all duration-150"
                                >
                                  <span className="inline-block bg-amber-500/90 px-1 py-0.5 text-[8px] font-bold uppercase text-slate-950">
                                    Subject
                                  </span>
                                </div>
                              )}

                              {/* Gameplay Tracked Region Overlay */}
                              <div
                                data-testid="source-gameplay-overlay"
                                style={{
                                  left: `${(dynamicGameX * 100).toFixed(2)}%`,
                                  top: `${(sl.gameplayRect.y * 100).toFixed(2)}%`,
                                  width: `${(sl.gameplayRect.width * 100).toFixed(2)}%`,
                                  height: `${(sl.gameplayRect.height * 100).toFixed(2)}%`,
                                }}
                                className="absolute flex flex-col justify-between border-2 border-indigo-400 bg-indigo-500/5 transition-all duration-150"
                              >
                                <span className="self-end bg-indigo-600/90 px-1 py-0.5 text-[9px] font-bold uppercase text-white">
                                  {activeLayout === "stream_split"
                                    ? "Gameplay → Bottom"
                                    : "Subject Crop"}
                                </span>
                              </div>

                              <LiveCaptionOverlay
                                activeCue={activeCue}
                                playheadSec={playheadSec}
                                captionTheme={effectiveCaptionTheme}
                                renderSettings={effectiveRenderSettings}
                              />
                            </div>
                          ) : (
                            <div className="pointer-events-none absolute inset-0">
                              <div
                                style={overlayBoxStyle}
                                className="absolute flex flex-col justify-between border-2 border-indigo-400 bg-indigo-500/5 shadow-[0_0_0_9999px_rgba(0,0,0,0.48)] transition-all duration-150"
                              >
                                <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-200">
                                  <span>{effectiveAspectRatio} Output</span>
                                  <span>{effectiveCropMode}</span>
                                </div>
                                <LiveCaptionOverlay
                                  activeCue={activeCue}
                                  playheadSec={playheadSec}
                                  captionTheme={effectiveCaptionTheme}
                                  renderSettings={effectiveRenderSettings}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="p-8 text-center text-xs text-slate-400">
                      {project.isDemoData
                        ? "Sample metadata preview (no source video attached)."
                        : "Upload a source video to preview playback and framing."}
                    </div>
                  )}
                </div>

                {/* Transport Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-3.5 py-2.5 text-slate-100">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!sourceVideo?.playbackUrl}
                      onClick={handleTogglePlay}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                    >
                      {isPlaying ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {isPlaying ? "Pause" : "Play Clip"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLoopRange((v) => !v)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium",
                        loopRange
                          ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                          : "border-slate-700 text-slate-300"
                      )}
                    >
                      <Repeat className="h-3.5 w-3.5" />
                      Loop
                    </button>
                  </div>

                  <div className="font-mono text-[11px] text-slate-300">
                    {formatTimecode(startSec)} → {formatTimecode(endSec)} (
                    {(endSec - startSec).toFixed(1)}s)
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Synchronized Interactive NLE Timeline */}
          <StudioTimeline
            durationSec={totalDuration}
            playheadSec={playheadSec}
            activeStartSec={startSec}
            activeEndSec={endSec}
            activeCandidateId={selectedCandidate?.id ?? null}
            candidates={candidates}
            captionCues={captionCues}
            transcriptSegments={transcript}
            onSeek={handleSeek}
            onSelectCandidate={(cid) => {
              const found = candidates.find((c) => c.id === cid) ?? null;
              loadCandidateIntoEditor(found, transcript);
            }}
            onRangeChange={syncRange}
          />
        </section>

        {/* RIGHT PANEL: Agents | Properties | Captions | AI Assistant | Social | Transcript */}
        <aside className="lg:col-span-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#121722]">
            <div className="mb-4 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
              <button
                type="button"
                data-testid="tab-agents"
                onClick={() => setRightTab("agents")}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "agents"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <Bot className="h-3.5 w-3.5" />
                Agents
              </button>
              <button
                type="button"
                data-testid="tab-properties"
                onClick={() => setRightTab("properties")}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "properties"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <Sliders className="h-3.5 w-3.5" />
                Properties
              </button>
              <button
                type="button"
                data-testid="tab-captions"
                onClick={() => setRightTab("captions")}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "captions"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <Subtitles className="h-3.5 w-3.5" />
                Captions
              </button>
              <button
                type="button"
                data-testid="tab-assistant"
                onClick={() => {
                  setRightTab("assistant");
                  if (
                    selectedCandidate &&
                    selectedCandidate.creativeSuggestions.length === 0
                  ) {
                    void handleRegenerateSuggestions();
                  }
                }}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "assistant"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI Assistant
                {selectedCandidate &&
                  selectedCandidate.creativeSuggestions.filter(
                    (s) => s.status === "pending"
                  ).length > 0 && (
                    <span className="rounded-full bg-indigo-500 px-1 text-[9px] font-bold text-white">
                      {
                        selectedCandidate.creativeSuggestions.filter(
                          (s) => s.status === "pending"
                        ).length
                      }
                    </span>
                  )}
              </button>
              <button
                type="button"
                data-testid="tab-social"
                onClick={() => setRightTab("social")}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "social"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <Share2 className="h-3.5 w-3.5" />
                Social
              </button>
              <button
                type="button"
                data-testid="tab-transcript"
                onClick={() => setRightTab("transcript")}
                className={cn(
                  "inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition",
                  rightTab === "transcript"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                )}
              >
                <FileText className="h-3.5 w-3.5" />
                Transcript
              </button>
            </div>

            {rightTab === "agents" && (
              <AgentActivityPanel
                workflowRun={workflowRun}
                tasks={agentTasks}
                jobs={jobs}
                agentRuntime={agentRuntime}
                isDemoData={project.isDemoData}
                hasTranscript={transcript.length > 0}
                busy={busyAction}
                onStartAgents={handleStartAgents}
                onCancelAgents={handleCancelAgents}
                onRetryJob={handleRetryJob}
                hasCandidates={candidates.length > 0}
                hasRenderedOutput={renders.some((r) => r.status === "SUCCEEDED")}
                onSelectStudioStage={setRightTab}
              />
            )}

            {rightTab === "properties" && (
              <ClipPropertiesPanel
                projectId={project.id}
                candidate={selectedCandidate}
                totalDuration={totalDuration}
                playheadSec={playheadSec}
                isDemoData={project.isDemoData}
                hasSourceVideo={Boolean(sourceVideo)}
                titleText={titleText}
                startSec={startSec}
                endSec={endSec}
                aspectRatio={aspectRatio}
                cropMode={cropMode}
                customX={customX}
                customY={customY}
                customWidth={customWidth}
                customHeight={customHeight}
                captionTheme={captionTheme}
                renderSettings={renderSettings}
                normalizeAudio={normalizeAudio}
                captionCues={captionCues}
                saving={saving}
                rendering={rendering}
                detectingLayout={detectingLayout}
                isPlaceholderTranscript={isPlaceholderCaptions}
                streamLayoutNotice={streamLayoutNotice}
                canUndoStyle={editUndoStack.length > 0}
                onUndoStyle={handleUndoStyle}
                onChangeTitle={setTitleText}
                onRangeChange={syncRange}
                onChangeAspectRatio={handleAspectRatioChange}
                onChangeCropMode={handleCropModeChange}
                onChangeCustomCrop={(next) => {
                  setCustomX(next.x);
                  setCustomY(next.y);
                  setCustomWidth(next.w);
                  setCustomHeight(next.h);
                }}
                onAutoDetectStreamLayout={handleAutoDetectStreamLayout}
                onChangeCaptionTheme={handleCaptionThemeChange}
                onChangeRenderSettings={handleRenderSettingsChange}
                onChangeNormalizeAudio={(val) => {
                  captureUndoPoint();
                  setNormalizeAudio(val);
                }}
                onChangeCaptionCues={setCaptionCues}
                onResetCuesFromTranscript={() =>
                  setCaptionCues(
                    transcript
                      .filter((s) => s.endSec > startSec && s.startSec < endSec)
                      .map((s, idx) => ({
                        id: `cue-${Date.now()}-${idx}`,
                        startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
                        endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
                        text: s.text,
                      }))
                  )
                }
                onSaveEdits={handleSaveEdits}
                onApproveToggle={(status) =>
                  selectedCandidate && handleApproveStatus(selectedCandidate.id, status)
                }
                onRenderClip={() => handleRenderClip(false)}
              />
            )}

            {rightTab === "captions" && (
              <CaptionStudioPanel
                totalDuration={totalDuration}
                startSec={startSec}
                endSec={endSec}
                captionTheme={captionTheme}
                renderSettings={renderSettings}
                captionCues={captionCues}
                isPlaceholderTranscript={isPlaceholderCaptions}
                onChangeCaptionTheme={handleCaptionThemeChange}
                onChangeRenderSettings={handleRenderSettingsChange}
                onChangeCaptionCues={setCaptionCues}
                onResetCuesFromTranscript={() =>
                  setCaptionCues(
                    transcript
                      .filter((s) => s.endSec > startSec && s.startSec < endSec)
                      .map((s, idx) => ({
                        id: `cue-${Date.now()}-${idx}`,
                        startSec: Number(Math.max(startSec, s.startSec).toFixed(2)),
                        endSec: Number(Math.min(endSec, s.endSec).toFixed(2)),
                        text: s.text,
                      }))
                  )
                }
                batchCount={
                  candidates.filter((c) => c.id !== selectedCandidate?.id).length
                }
                onBatchApplyCaptionBackground={(showBg) =>
                  handleBatchApplyFraming(
                    candidates
                      .filter((c) => c.id !== selectedCandidate?.id)
                      .map((c) => c.id),
                    { showCaptionBackground: showBg }
                  )
                }
                onSaveCaptionSettings={handleSaveEdits}
                saving={saving}
              />
            )}

            {rightTab === "assistant" && (
              <AiSuggestionsPanel
                candidateStatus={selectedCandidate?.status ?? "PROPOSED"}
                suggestions={selectedCandidate?.creativeSuggestions ?? []}
                activePreviewSuggestionId={previewSuggestion?.id ?? null}
                busySuggestionId={busySuggestionId}
                isRegenerating={isRegeneratingSuggestions}
                onPreviewSuggestion={(item) => {
                  setPreviewSuggestion(item);
                  setPreviewCompareOriginal(false);
                }}
                onApplySuggestion={handleApplySuggestion}
                onDismissSuggestion={handleDismissSuggestion}
                onRegenerateSuggestions={handleRegenerateSuggestions}
              />
            )}

            {rightTab === "social" && (
              <SocialCaptionsPanel
                bundle={selectedCandidate?.socialCaptions ?? null}
                isGenerating={isGeneratingSocial}
                onGenerate={handleGenerateSocialCaptions}
                onSaveEditedCaption={handleSaveSocialEdit}
              />
            )}

            {rightTab === "transcript" && (
              <div className="space-y-3">
                {!project.isDemoData && sourceVideo && (
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                        <Subtitles className="h-3.5 w-3.5 text-indigo-500" />
                        Speech Captions & Language
                      </span>
                      {initialTranscriptRuntime && (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[9px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {initialTranscriptRuntime.configuredProvider}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label="Transcription language"
                        value={captionLanguage}
                        onChange={(e) =>
                          setCaptionLanguage(
                            e.target.value as TranscriptionLanguage
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      >
                        {ALLOWED_TRANSCRIPTION_LANGUAGES.map((lang) => (
                          <option key={lang} value={lang}>
                            {TRANSCRIPTION_LANGUAGE_LABELS[lang]}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        disabled={generatingCaptions || importingSubtitles}
                        onClick={handleGenerateCaptions}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        {generatingCaptions && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        Generate Captions
                      </button>

                      <input
                        ref={subtitleUploadInputRef}
                        type="file"
                        accept=".srt,.vtt"
                        className="hidden"
                        onChange={(e) => {
                          void handleImportSubtitleFile(
                            e.target.files?.[0] ?? null
                          );
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={importingSubtitles || generatingCaptions}
                        onClick={() => subtitleUploadInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      >
                        {importingSubtitles && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        Import .srt/.vtt
                      </button>
                    </div>

                    {captionError && (
                      <div
                        role="alert"
                        className="space-y-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300"
                      >
                        <div className="flex items-start gap-1.5">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{captionError}</span>
                        </div>
                        <button
                          type="button"
                          onClick={handleGenerateCaptions}
                          className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500"
                        >
                          Retry Caption Generation
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="search"
                    value={transcriptQuery}
                    onChange={(e) => setTranscriptQuery(e.target.value)}
                    placeholder="Search transcript or speaker..."
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div className="max-h-[600px] space-y-2 overflow-y-auto pr-1">
                  {filteredTranscript.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      No transcript segments available yet.
                    </div>
                  ) : (
                    filteredTranscript.map((seg) => {
                      const inside =
                        seg.endSec > startSec && seg.startSec < endSec;
                      return (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => handleSeek(seg.startSec)}
                          className={cn(
                            "block w-full rounded-xl border p-2.5 text-left text-xs transition",
                            inside
                              ? "border-indigo-500/40 bg-indigo-500/10"
                              : "border-slate-200 bg-slate-50/70 hover:border-indigo-400/50 dark:border-slate-800 dark:bg-slate-900/50"
                          )}
                        >
                          <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-indigo-500">
                            <span>
                              {formatTimecode(seg.startSec)} –{" "}
                              {formatTimecode(seg.endSec)}
                            </span>
                            {seg.speaker && <span>{seg.speaker}</span>}
                          </div>
                          <p className="text-slate-800 dark:text-slate-200">
                            {seg.text}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
