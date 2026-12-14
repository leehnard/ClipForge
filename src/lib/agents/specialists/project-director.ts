import { createAbortError } from "@/lib/process-registry";
import type { AgentProvider, DirectorPlan, ProjectEditingBrief } from "../types";
import {
  DIRECTOR_PLAN_JSON_SCHEMA,
  directorPlanSchema,
  wrapUntrustedContent,
} from "../schemas";
import { DeterministicStudioAgentProvider } from "../providers/deterministic-provider";

const PROJECT_DIRECTOR_SYSTEM_PROMPT = `You are the Project Director Agent for ClipForge AI Clip Studio.
Your responsibilities:
- Interpret the creator's editing instructions, target platform, aspect ratio, style, and desired clip count.
- Produce a structured workflow plan coordinating Video Analysis, Clip Selection, Caption, Editing, and Quality Control agents.
- Require human approval before final export unless explicitly skipped.
- Never attempt to run shell commands or directly manipulate video files.`;

export async function runProjectDirectorAgent(params: {
  provider: AgentProvider;
  fallback: DeterministicStudioAgentProvider;
  workflowRunId: string;
  brief: ProjectEditingBrief;
  signal?: AbortSignal;
  jobId?: string;
}): Promise<{
  plan: DirectorPlan;
  providerId: string;
  model: string;
  summary: string;
  durationMs: number;
}> {
  if (params.signal?.aborted) {
    throw createAbortError("Project Director aborted.");
  }

  const handle = await params.provider.createTask({
    projectId: params.brief.projectId,
    workflowRunId: params.workflowRunId,
    agentRole: "PROJECT_DIRECTOR",
    taskType: "DIRECTOR_PLAN",
    payload: { brief: params.brief },
  });

  const userPrompt = [
    `Project Title: ${wrapUntrustedContent("PROJECT_TITLE", params.brief.projectTitle)}`,
    `Target Platform: ${params.brief.targetPlatform}`,
    `Output Aspect Ratio: ${params.brief.outputAspectRatio}`,
    `Editing Style: ${params.brief.editingStyle}`,
    `Default Caption Style: ${params.brief.defaultCaptionTheme}`,
    `Desired Clip Count: ${params.brief.desiredClipCount}`,
    `Video Duration (sec): ${params.brief.videoDurationSec.toFixed(2)}`,
    `Editing Instructions:\n${wrapUntrustedContent("EDITING_INSTRUCTIONS", params.brief.editingInstructions || "Select the strongest self-contained highlight moments with crisp hooks.")}`,
  ].join("\n");

  const execRes = await params.provider.executeTask({
    handle,
    systemPrompt: PROJECT_DIRECTOR_SYSTEM_PROMPT,
    userPrompt,
    jsonSchema: DIRECTOR_PLAN_JSON_SCHEMA as unknown as Record<string, unknown>,
    context: { brief: params.brief },
    signal: params.signal,
    jobId: params.jobId,
  });

  if (params.signal?.aborted || execRes.status === "CANCELLED") {
    throw createAbortError("Project Director cancelled.");
  }

  if (execRes.status === "COMPLETED" && execRes.output) {
    const parsed = directorPlanSchema.safeParse(execRes.output);
    if (parsed.success) {
      const plan: DirectorPlan = {
        ...parsed.data,
        agentSteps: [
          {
            agentRole: "PROJECT_DIRECTOR",
            objective: "Interpret editing brief and orchestrate agent DAG",
            dependsOn: [],
          },
          {
            agentRole: "VIDEO_ANALYSIS",
            objective: "Analyze transcript segments and propose grounded highlights",
            dependsOn: ["PROJECT_DIRECTOR"],
          },
          {
            agentRole: "CLIP_SELECTION",
            objective: "Rank, deduplicate, and select platform-fit self-contained clips",
            dependsOn: ["VIDEO_ANALYSIS"],
          },
          {
            agentRole: "CAPTION",
            objective: "Prepare timed captions, emphasis keywords, and styling",
            dependsOn: ["CLIP_SELECTION"],
          },
          {
            agentRole: "EDITING",
            objective: "Synthesize structured FFmpeg edit plans per clip",
            dependsOn: ["CAPTION"],
          },
          {
            agentRole: "QUALITY_CONTROL",
            objective: "Validate pre-render specs and post-render media integrity",
            dependsOn: ["EDITING"],
          },
        ],
      };
      return {
        plan,
        providerId: execRes.providerId,
        model: execRes.model,
        summary: execRes.summary,
        durationMs: execRes.durationMs,
      };
    }
  }

  // Fallback to built-in deterministic director if external provider failed or returned invalid schema
  if (params.provider.id !== "deterministic") {
    const detHandle = await params.fallback.createTask({
      projectId: params.brief.projectId,
      workflowRunId: params.workflowRunId,
      agentRole: "PROJECT_DIRECTOR",
      taskType: "DIRECTOR_PLAN",
      payload: { brief: params.brief },
    });
    const detRes = await params.fallback.executeTask<DirectorPlan>({
      handle: detHandle,
      systemPrompt: PROJECT_DIRECTOR_SYSTEM_PROMPT,
      userPrompt,
      jsonSchema: DIRECTOR_PLAN_JSON_SCHEMA as unknown as Record<string, unknown>,
      context: { brief: params.brief },
      signal: params.signal,
      jobId: params.jobId,
    });
    if (params.signal?.aborted || detRes.status === "CANCELLED") {
      throw createAbortError("Project Director cancelled.");
    }
    if (detRes.status === "COMPLETED" && detRes.output) {
      return {
        plan: detRes.output,
        providerId: detRes.providerId,
        model: detRes.model,
        summary: `${detRes.summary} (deterministic fallback)`,
        durationMs: detRes.durationMs,
      };
    }
  }

  throw new Error(execRes.error ?? "Project Director failed to build workflow plan.");
}
