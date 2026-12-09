import { TFunction } from "i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { MAX_EARLIER_LABELS_PER_LANGUAGE } from "@formbricks/types/surveys/earlier-labels";
import {
  type TPublishedLockStoredSurvey,
  type TPublishedLockViolation,
  type TUnlockedOptionText,
  getPublishedLockViolations,
} from "@formbricks/types/surveys/published-lock";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TEditorIssue, withKey } from "./validation-issue-types";

export interface TPublishedLockContext {
  /** The survey as the server stores it: the lock compares the edit against it. */
  storedSurvey: TPublishedLockStoredSurvey;
  unlockedOptionTexts: readonly TUnlockedOptionText[];
}

/**
 * The refusals an author fixes in an unlocked option's text (ADR 0069). The other lock refusals cannot come
 * from the editor, which keeps those fields read-only, so they stay with the save's error bar.
 */
const describeOptionTextRefusal = (violation: TPublishedLockViolation, t: TFunction): string | null => {
  // Literal t() calls, so the translation scanner sees every key in use.
  switch (violation.kind) {
    case "option_text_emptied":
      return t("workspace.surveys.edit.lock_explanation_option_text_emptied");
    case "option_text_reused":
      return t("workspace.surveys.edit.lock_explanation_option_text_reused", {
        text: violation.text ?? "",
        option: violation.otherOptionText ?? "",
      });
    case "option_text_rename_limit":
      return t("workspace.surveys.edit.lock_explanation_option_text_rename_limit", {
        max: MAX_EARLIER_LABELS_PER_LANGUAGE,
      });
    default:
      return null;
  }
};

/** Where in the survey a violation sits: `["blocks", b, "elements", e, list, index, "label", language]`. */
const getOptionPlace = (path: TPublishedLockViolation["path"]) => {
  const [blocks, blockIndex, elements, elementIndex, list, optionIndex] = path;
  if (blocks !== "blocks" || elements !== "elements") return null;
  if (typeof blockIndex !== "number" || typeof elementIndex !== "number") return null;
  if (typeof list !== "string" || typeof optionIndex !== "number") return null;
  return { blockIndex, elementIndex, field: `${list}.${optionIndex}.label` };
};

/**
 * The option texts the published lock would refuse, each on its option's input, like any other error the
 * editor finds before a save. A translation names its language, since the input may show another one.
 */
export const getOptionTextLockIssues = (
  survey: TSurvey,
  { storedSurvey, unlockedOptionTexts }: TPublishedLockContext,
  t: TFunction,
  locale: string
): TEditorIssue[] =>
  getPublishedLockViolations(storedSurvey, survey, { unlockedOptionTexts }).flatMap((violation) => {
    const message = describeOptionTextRefusal(violation, t);
    const place = getOptionPlace(violation.path);
    if (!message || !place) return [];
    const { languageCode } = violation;
    const language =
      languageCode && languageCode !== "default"
        ? (getLanguageLabel(languageCode, locale) ?? languageCode)
        : null;
    return [
      withKey({
        tab: "elements",
        targetId: violation.elementId,
        level: "field",
        field: place.field,
        message: language ? `${language}: ${message}` : message,
        location: t("workspace.surveys.edit.issue_location_question", {
          blockNumber: place.blockIndex + 1,
          questionNumber: place.elementIndex + 1,
        }),
      }),
    ];
  });
