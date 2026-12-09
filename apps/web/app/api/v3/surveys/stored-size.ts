import { jsonByteLength } from "@formbricks/types/surveys/copied-options-fill";
import { SURVEY_SAVE_MAX_BODY_BYTES } from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import type { InvalidParam } from "@/app/api/v3/lib/response";

/**
 * The largest survey document a v3 write may leave stored (ENG-7264): the editor's save cap less 1 MiB.
 * The 1 MiB is the budget for what the editor's save body holds and the v3 document does not: follow-ups
 * (their email HTML), styling and project overrides, recaptcha and single-use settings, the compiled
 * CSS, the segment and triggers, and the answer codes the write fills in after this check. A v3 write grows a survey past its request (generated ids, copied options, row
 * show-ifs, and PATCH and block edits add to what is stored), and a survey past the editor's cap could no
 * longer be saved in the editor.
 */
export const V3_SURVEY_DOCUMENT_MAX_BYTES = SURVEY_SAVE_MAX_BODY_BYTES - 1024 * 1024;

const MIB = 1024 * 1024;

/**
 * The issue for a document past {@link V3_SURVEY_DOCUMENT_MAX_BYTES}, or null. A survey already stored
 * past it may still be written as long as the write does not grow it, so a survey that size can still be
 * fixed. Measures the stored document only when the new one is over.
 */
export function getV3SurveyDocumentSizeIssue(document: unknown, stored?: unknown): InvalidParam | null {
  const size = jsonByteLength(document);
  if (size <= V3_SURVEY_DOCUMENT_MAX_BYTES) return null;
  if (stored !== undefined && size <= jsonByteLength(stored)) return null;
  return {
    name: "blocks",
    code: "limit_exceeded",
    reason: `The survey would be ${(size / MIB).toFixed(1)} MiB, and a survey may be at most ${String(V3_SURVEY_DOCUMENT_MAX_BYTES / MIB)} MiB so it can still be saved in the editor; split it into smaller surveys or remove blocks`,
  };
}
