import "server-only";
import {
  collectDeclaredFieldNames,
  describeDeclaredFieldNameError,
  validateNewDeclaredFieldNames,
} from "@formbricks/types/surveys/declared-field-guard";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { APP_SURVEY_TRIGGER_REQUIRED_MESSAGE } from "@/lib/survey/publish-rule";
import { isAppSurveyBlockedFromPublishing } from "@/modules/ee/creatives/lib/survey-publish";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import type { TV3SurveyDocument } from "./schemas";
import { getV3SurveyIntroducedMediaInvalidParams } from "./validation";

/**
 * The checks a merged v3 survey patch document passes before anything is written, workspace languages
 * included: media it introduces, an app survey it would publish with nothing to open it, and the names of
 * the fields it newly declares. Each refusal is a `V3SurveyReferenceValidationError`.
 */
export async function assertV3SurveyPatchDocumentAllowed(
  currentSurvey: TSurvey,
  document: TV3SurveyDocument
): Promise<void> {
  // Same rule as prepare's validation (ENG-3975): media the stored survey already had does not block a
  // patch that leaves it untouched.
  const mediaInvalidParams = getV3SurveyIntroducedMediaInvalidParams(document.blocks, currentSurvey.blocks);
  if (mediaInvalidParams.length > 0) {
    throw new V3SurveyReferenceValidationError(mediaInvalidParams);
  }

  // An app survey can never be shown without a trigger or a creative that opens it, so reject setting a
  // non-draft status with neither. Triggers only change when the patch carries a `distribution`
  // (top-level replacement); otherwise the survey keeps its current triggers.
  const effectiveTriggers = document.distribution ? document.distribution.triggers : currentSurvey.triggers;
  if (
    await isAppSurveyBlockedFromPublishing({
      surveyId: currentSurvey.id,
      workspaceId: currentSurvey.workspaceId,
      type: currentSurvey.type,
      status: document.status,
      triggers: effectiveTriggers,
    })
  ) {
    throw new V3SurveyReferenceValidationError([
      { name: "triggers", reason: APP_SURVEY_TRIGGER_REQUIRED_MESSAGE },
    ]);
  }

  // ENG-1839: a newly declared field may not take a reserved name. Before the transaction, so a
  // refusal is a validation response rather than a rollback, and before `ensureV3WorkspaceLanguages`
  // — which writes workspace languages — so a rejected patch creates nothing. Names `currentSurvey`
  // already declares are grandfathered and pass untouched.
  //
  // The declared names come from the legacy keys alone: prepare derived them from `embeddedFields`
  // when the request sent it (ENG-6930), and the flat v3 entries are not the `{ field, link }` pairs
  // the guard and the code filler read.
  const declared = { variables: document.variables, hiddenFields: document.hiddenFields };
  const declaredFieldNameErrors = validateNewDeclaredFieldNames({
    existing: collectDeclaredFieldNames(currentSurvey),
    incoming: collectDeclaredFieldNames(declared),
  });
  if (declaredFieldNameErrors.length > 0) {
    throw new V3SurveyReferenceValidationError(
      declaredFieldNameErrors.map((error) => ({
        name: error.field,
        reason: describeDeclaredFieldNameError(error),
        code: "forbidden_identifier" as const,
        identifier: error.field,
      }))
    );
  }
}
