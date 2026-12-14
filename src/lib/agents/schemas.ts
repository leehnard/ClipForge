import { z } from "zod";
import {
  ALLOWED_ASPECT_RATIOS,
  DEFAULT_RENDER_SETTINGS,
  renderSettingsSchema,
} from "@/lib/validation/clip";

export function wrapUntrustedContent(label: string, rawText: string): string {
  const safeLabel = label.replace(/[^A-Z0-9_]/gi, "_").toUpperCase();
  const sanitized = rawText
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(new RegExp(`</?UNTRUSTED_${safeLabel}>`, "gi"), "[TAG_FILTERED]")
    .trim();
  return `<UNTRUSTED_${safeLabel}>\n${sanitized}\n</UNTRUSTED_${safeLabel}>`;
}

export const directorPlanSchema = z.object({
  strategySummary: z.string().trim().min(10).max(600),
  targetPlatform: z.string().trim().min(2).max(40),
  outputAspectRatio: z.enum(ALLOWED_ASPECT_RATIOS),
  editingStyle: z.string().trim().min(2).max(40),
  defaultCaptionTheme: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]),
  desiredClipCount: z.number().int().min(1).max(12),
  minClipSec: z.number().min(3).max(60),
  maxClipSec: z.number().min(10).max(180),
  requiresHumanApproval: z.boolean().default(true),
  focusKeywords: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});

export const videoAnalysisProposalSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(5).max(320),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  selectionReason: z.string().trim().min(8).max(500),
  confidenceScore: z.number().min(0).max(1),
  score: z.number().min(0).max(100),
  tags: z.array(z.string().trim().min(1).max(32)).min(1).max(5),
  suggestedAspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).default("9:16"),
  suggestedCropMode: z.enum(["AUTO", "CENTER", "LEFT", "RIGHT"]).default("AUTO"),
});

export const videoAnalysisOutputSchema = z.object({
  candidates: z.array(videoAnalysisProposalSchema).min(1).max(20),
});

export const clipSelectionItemSchema = z.object({
  index: z.number().int().min(0),
  rank: z.number().int().min(1),
  confidenceScore: z.number().min(0).max(1),
  selectionNotes: z.string().trim().min(5).max(300),
});

export const clipSelectionOutputSchema = z.object({
  selected: z.array(clipSelectionItemSchema).min(1).max(12),
});

export const captionAgentOutputSchema = z.object({
  captionTheme: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]),
  captionPosition: z.enum(["bottom", "center", "top"]).default("bottom"),
  captionPrimaryColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default("#FFFFFF"),
  captionHighlightColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default("#FFE826"),
  emphasisWords: z.array(z.string().trim().min(1).max(40)).max(25).default([]),
});

export const structuredEditPlanSchema = z.object({
  clipId: z.string().trim().min(1).max(120),
  titleText: z.string().trim().min(1).max(140),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  aspectRatio: z.enum(ALLOWED_ASPECT_RATIOS).default("9:16"),
  cropMode: z.enum(["AUTO", "CENTER", "LEFT", "RIGHT", "CUSTOM"]).default("AUTO"),
  customCropX: z.number().min(0).max(1).nullable().optional(),
  customCropY: z.number().min(0).max(1).nullable().optional(),
  customCropWidth: z.number().gt(0.05).max(1).nullable().optional(),
  customCropHeight: z.number().gt(0.05).max(1).nullable().optional(),
  captionStyle: z.enum(["CLEAN", "BOLD", "WORD_BY_WORD"]).default("BOLD"),
  captionPosition: z.enum(["bottom", "center", "top"]).default("bottom"),
  captionPrimaryColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default("#FFFFFF"),
  captionHighlightColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default("#FFE826"),
  emphasisWords: z.array(z.string().trim().min(1).max(40)).max(40).default([]),
  normalizeAudio: z.boolean().default(true),
  transitionIn: z.enum(["none", "fade"]).default("none"),
  transitionOut: z.enum(["none", "fade"]).default("none"),
  transitionDurationSec: z.number().min(0).max(1.0).default(0.25),
  targetPlatform: z.string().trim().min(2).max(40).default("tiktok"),
  renderSettings: renderSettingsSchema.default(DEFAULT_RENDER_SETTINGS),
});

export const qcCheckItemSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(["info", "warning", "error"]),
  message: z.string().min(1),
  fixable: z.boolean(),
  field: z.string().optional(),
});

export const qcReportSchema = z.object({
  phase: z.enum(["pre-render", "post-render"]),
  passed: z.boolean(),
  fixable: z.boolean(),
  checkedAt: z.string(),
  issues: z.array(qcCheckItemSchema),
  summary: z.string().min(1),
  metadata: z
    .object({
      width: z.number().optional(),
      height: z.number().optional(),
      durationSec: z.number().optional(),
      fileSizeBytes: z.number().optional(),
      hasVideo: z.boolean().optional(),
      hasAudio: z.boolean().optional(),
    })
    .optional(),
});

export function validateStructuredEditPlan(
  raw: unknown,
  sourceDurationSec: number
): { valid: true; plan: z.infer<typeof structuredEditPlanSchema> } | { valid: false; errors: string[] } {
  const parsed = structuredEditPlanSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map(
        (i) => `${i.path.join(".") || "plan"}: ${i.message}`
      ),
    };
  }

  const plan = parsed.data;
  const errors: string[] = [];
  if (plan.endSec <= plan.startSec) {
    errors.push("endSec must be strictly greater than startSec.");
  }
  if (plan.endSec - plan.startSec < 3) {
    errors.push("Clip duration must be at least 3 seconds.");
  }
  if (sourceDurationSec > 0 && plan.endSec > sourceDurationSec + 0.05) {
    errors.push(
      `endSec (${plan.endSec.toFixed(2)}s) exceeds source video duration (${sourceDurationSec.toFixed(2)}s).`
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, plan };
}

export const DIRECTOR_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    strategySummary: { type: "string" },
    targetPlatform: { type: "string" },
    outputAspectRatio: { type: "string", enum: ["9:16", "1:1", "4:5", "16:9"] },
    editingStyle: { type: "string" },
    defaultCaptionTheme: {
      type: "string",
      enum: ["CLEAN", "BOLD", "WORD_BY_WORD"],
    },
    desiredClipCount: { type: "integer" },
    minClipSec: { type: "number" },
    maxClipSec: { type: "number" },
    requiresHumanApproval: { type: "boolean" },
    focusKeywords: { type: "array", items: { type: "string" } },
  },
  required: [
    "strategySummary",
    "targetPlatform",
    "outputAspectRatio",
    "editingStyle",
    "defaultCaptionTheme",
    "desiredClipCount",
    "minClipSec",
    "maxClipSec",
    "requiresHumanApproval",
    "focusKeywords",
  ],
} as const;
