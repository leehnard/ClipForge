import { z } from "zod";

export const ALLOWED_CLIP_TAGS = [
  "hook",
  "funny",
  "insight",
  "story",
  "high energy",
  "lesson",
  "surprising",
  "quotable",
] as const;

export const rawProposedClipSchema = z.object({
  title: z.string().trim().min(3).max(120),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  selectionReason: z.string().trim().min(10).max(500),
  score: z.number().min(0).max(100),
  tags: z.array(z.string().trim().min(1).max(32)).min(1).max(5),
  suggestedCropMode: z.enum(["AUTO", "CENTER", "LEFT", "RIGHT"]).default("AUTO"),
});

export const clipAnalysisResponseSchema = z.object({
  candidates: z.array(rawProposedClipSchema).min(1).max(20),
});

export type RawProposedClip = z.infer<typeof rawProposedClipSchema>;
export type ClipAnalysisStructuredResponse = z.infer<typeof clipAnalysisResponseSchema>;

export const CLIP_ANALYSIS_JSON_SCHEMA = {
  type: "object",
  properties: {
    candidates: {
      type: "array",
      description:
        "5 to 15 high-retention short-form clip candidates grounded strictly in the provided transcript timestamps.",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Concise punchy hook title for the proposed clip (<= 100 chars).",
          },
          startSec: {
            type: "number",
            description: "Exact start timestamp in seconds matching the provided transcript.",
          },
          endSec: {
            type: "number",
            description: "Exact end timestamp in seconds matching the provided transcript.",
          },
          selectionReason: {
            type: "string",
            description:
              "Specific rationale explaining hook, emotional shift, surprising statement, lesson, or comedic payoff.",
          },
          score: {
            type: "integer",
            description: "Estimated short-form highlight score from 0 to 100.",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description:
              'Short descriptive tags such as "hook", "funny", "insight", "story", "high energy".',
          },
          suggestedCropMode: {
            type: "string",
            enum: ["AUTO", "CENTER", "LEFT", "RIGHT"],
            description: "Suggested 9:16 portrait framing preset.",
          },
        },
        required: [
          "title",
          "startSec",
          "endSec",
          "selectionReason",
          "score",
          "tags",
          "suggestedCropMode",
        ],
      },
    },
  },
  required: ["candidates"],
} as const;
