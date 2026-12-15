import { defaultPhotoOptimizationInput } from "@formbricks/types/photo-optimization";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import type { TV3SurveyDocument } from "./schemas";
import { fillV3SurveyBlocks } from "./server-fill";

/**
 * ENG-7264: the copies a question new to the survey asks for, written before the patch is parsed. A
 * question already stored is taken as sent, whatever it holds: PATCH, block edits and reorders all
 * resend stored blocks, and one whose copies someone deleted must not get them back.
 */
export function fillPatchedBlocks(
  input: Record<string, unknown>,
  current: TV3SurveyDocument
): { ok: true; input: Record<string, unknown> } | { ok: false; invalidParams: InvalidParam[] } {
  if (!Array.isArray(input.blocks)) return { ok: true, input };
  const storedIds = new Set(current.blocks.flatMap((block) => block.elements.map((element) => element.id)));
  const filled = fillV3SurveyBlocks(input.blocks, { isNew: (id) => !storedIds.has(id) });
  return filled.ok
    ? { ok: true, input: defaultPhotoOptimizationInput({ ...input, blocks: filled.blocks }, current.blocks) }
    : filled;
}

/**
 * The patch fields that never grow a survey past what the editor can save: bounded scalars, the name
 * capped at `V3_SURVEY_NAME_MAX_CHARS`. Every other field is measured, so a field added to the patch
 * later is measured until it is listed here (fails closed). The size cap applies to what the caller sends
 * (CODING_STANDARDS.md "Input Limits"): a patch of these alone still succeeds on a survey already past it.
 */
export const SIZE_EXEMPT_PATCH_KEYS: ReadonlySet<string> = new Set([
  "name",
  "status",
  "showLanguageSwitch",
  "autoSelectLanguage",
]);

export const sendsSurveyContent = (patch: Readonly<Record<string, unknown>>): boolean =>
  Object.keys(patch).some((key) => !SIZE_EXEMPT_PATCH_KEYS.has(key));
