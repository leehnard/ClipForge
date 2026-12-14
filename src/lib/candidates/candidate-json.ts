import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  creativeSuggestionSchema,
  socialCaptionsBundleSchema,
  type CreativeSuggestion,
  type SocialCaptionsBundle,
} from "@/lib/validation/clip";

const creativeSuggestionsArraySchema = z.array(creativeSuggestionSchema);

export function extractCreativeSuggestions(
  editPlanJson: unknown
): CreativeSuggestion[] {
  if (!editPlanJson || typeof editPlanJson !== "object") return [];
  const raw = (editPlanJson as Record<string, unknown>).creativeSuggestions;
  const parsed = creativeSuggestionsArraySchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export function extractSocialCaptions(
  editPlanJson: unknown
): SocialCaptionsBundle | null {
  if (!editPlanJson || typeof editPlanJson !== "object") return null;
  const raw = (editPlanJson as Record<string, unknown>).socialCaptions;
  if (!raw) return null;
  const parsed = socialCaptionsBundleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function mergeEditPlanJson(
  existingEditPlanJson: unknown,
  updates: {
    creativeSuggestions?: CreativeSuggestion[];
    socialCaptions?: SocialCaptionsBundle | null;
  }
): Prisma.InputJsonValue {
  const base =
    existingEditPlanJson && typeof existingEditPlanJson === "object"
      ? { ...(existingEditPlanJson as Record<string, unknown>) }
      : {};
  if (updates.creativeSuggestions !== undefined) {
    base.creativeSuggestions = updates.creativeSuggestions;
  }
  if (updates.socialCaptions !== undefined) {
    base.socialCaptions = updates.socialCaptions;
  }
  return JSON.parse(JSON.stringify(base)) as Prisma.InputJsonValue;
}
