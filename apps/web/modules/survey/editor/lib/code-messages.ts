import { TFunction } from "i18next";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TCodeIssue, textStart } from "@formbricks/types/surveys/codes";
import { MAX_EARLIER_LABELS_PER_LANGUAGE } from "@formbricks/types/surveys/earlier-labels";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import {
  TPublishedLockViolation,
  TPublishedLockViolationKind,
} from "@formbricks/types/surveys/published-lock";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementBadgeText } from "@/modules/survey/lib/element-code-label";
import { getElementTypeLabel } from "@/modules/survey/lib/element-type-labels";
import {
  CODE_MAX_LENGTH,
  type TCodeKind,
  type TCodeListKey,
  getElementCodeIssues,
  optionIssueKey,
} from "./element-codes";

/**
 * The text under a code field that fails the check. One message per way a code can be wrong, chosen
 * from the validator's issue (`kind` and `reason`), so the field says why and the publish check agrees.
 * Literal `t()` calls, so the translation scanner sees every key.
 *
 * `clashLabel` names what a duplicate clashes with (see `getCodeClashLabel`).
 */
export const describeCodeIssue = (
  issue: TCodeIssue,
  kind: TCodeKind,
  t: TFunction,
  clashLabel?: string
): string => {
  const code = issue.value;
  switch (issue.kind) {
    // clashes_export_column: the export column this code would make is one the named question
    // already has.
    case "duplicate_question_code":
    case "duplicate_answer_code":
    case "duplicate_field_code":
    case "clashes_export_column":
      return t("workspace.surveys.edit.code_error_used_by", { code, name: clashLabel ?? issue.clashesWith });
    case "clashes_embedded_data":
      return t("workspace.surveys.edit.code_error_used_by_embedded_data", { code, name: issue.clashesWith });
    case "clashes_question_id":
      return t("workspace.surveys.edit.code_error_used_as_question_id", {
        code,
        name: clashLabel ?? issue.clashesWith,
      });
    case "invalid_format":
      switch (issue.reason) {
        case "empty":
          return t("workspace.surveys.edit.code_error_empty");
        case "must_start_with_lowercase_letter":
          return t("workspace.surveys.edit.code_error_start_lowercase");
        case "must_start_with_letter_or_digit":
          return t("workspace.surveys.edit.code_error_leading_underscore");
        case "double_underscore":
          return t("workspace.surveys.edit.code_error_double_underscore");
        case "trailing_underscore":
          return t("workspace.surveys.edit.code_error_trailing_underscore");
        case "too_long":
          return t("workspace.surveys.edit.code_error_too_long", { max: CODE_MAX_LENGTH[kind] });
        case "spss_reserved_word":
          return t("workspace.surveys.edit.code_error_spss_reserved", { code });
        case "export_column_name":
          return t("workspace.surveys.edit.code_error_export_column_taken", { code });
        default:
          return t("workspace.surveys.edit.code_error_characters");
      }
  }
  throw new Error("Unhandled code issue", { cause: issue.kind satisfies never });
};

/**
 * A question as a reader would name it: its text in quotes and its block, or, while it has no text yet,
 * its type ("an untitled Multi-Select in Block 3"). Never its ID, which no author recognises.
 */
const describeQuestionInBlock = (block: TSurveyBlock, element: TSurveyElement, t: TFunction): string => {
  const question = getTextContent(getLocalizedValue(element.headline, "default"));
  if (question) {
    return t("workspace.surveys.edit.code_clash_question_in_block", { question, block: block.name });
  }
  return t("workspace.surveys.edit.code_clash_untitled_question_in_block", {
    type: getElementTypeLabel(element.type, t),
    block: block.name,
  });
};

/**
 * Why a name cannot be taken when it is a question's code, in the Recode section's words for a clash
 * ("q2 is already used by “How are you?” in Block 1"). `undefined` when no question has that code.
 * Case-insensitive, like `validateId`, which refuses such a name for an Embedded Data field.
 */
export const describeQuestionCodeClash = (
  survey: TSurvey,
  name: string,
  t: TFunction
): string | undefined => {
  const wanted = name.toLowerCase();
  for (const block of survey.blocks) {
    for (const element of block.elements) {
      const code = "code" in element ? element.code : undefined;
      if (code?.toLowerCase() === wanted) {
        return t("workspace.surveys.edit.code_error_used_by", {
          code,
          name: describeQuestionInBlock(block, element, t),
        });
      }
    }
  }
  return undefined;
};

/**
 * An older survey's question whose ID reads like a code, named by its code (its ID while it has none)
 * and the start of its text: "q1f (“How often do you…”)".
 */
const describeQuestionById = (survey: TSurvey, elementId: string, t: TFunction): string | undefined => {
  for (const block of survey.blocks) {
    const element = block.elements.find((candidate) => candidate.id === elementId);
    if (!element) continue;
    const name = ("code" in element ? element.code : undefined) ?? element.id;
    const question = textStart(getTextContent(getLocalizedValue(element.headline, "default")));
    return question
      ? t("workspace.surveys.edit.code_clash_question_code_with_text", { name, question })
      : name;
  }
  return undefined;
};

/** The clashes with a question: its code, a column its export has, or the code of one of its form fields. */
const QUESTION_CLASH_KINDS: ReadonlySet<TCodeIssue["kind"]> = new Set([
  "duplicate_question_code",
  "duplicate_field_code",
  "clashes_export_column",
]);

/**
 * What a duplicate code clashes with, as a reader would name it: a question by its text and block
 * ("“How are you?” in Block 1", or "an untitled Multi-Select in Block 3" without text), an answer by its label, the question whose ID a code equals by its code and text
 * ("q1f (“How often do you…”)"). `undefined` for the other kinds.
 */
export const getCodeClashLabel = (survey: TSurvey, issue: TCodeIssue, t: TFunction): string | undefined => {
  if (!issue.clashesWith) return undefined;
  const [, blockIdx, , elementIdx, listKey] = issue.path;

  if (QUESTION_CLASH_KINDS.has(issue.kind)) {
    for (const block of survey.blocks) {
      const element = block.elements.find((candidate) => candidate.id === issue.clashesWith);
      if (element) return describeQuestionInBlock(block, element, t);
    }
    return undefined;
  }

  if (issue.kind === "clashes_question_id") return describeQuestionById(survey, issue.clashesWith, t);

  if (issue.kind === "duplicate_answer_code" && typeof listKey === "string") {
    const element = survey.blocks[blockIdx as number]?.elements[elementIdx as number] as
      | Record<string, unknown>
      | undefined;
    const options = (element?.[listKey] ?? []) as { id: string; label?: Record<string, string> }[];
    const label = options.find((option) => option.id === issue.clashesWith)?.label;
    return label ? getLocalizedValue(label, "default") || undefined : undefined;
  }
  return undefined;
};

/**
 * The message of the code issue a schema error points at, in the editor's own words: `path` is the Zod issue's
 * path (`blocks.<b>.elements.<e>.code`, or `...<list>.<i>.code` for an answer or field code). `undefined` when the path
 * is not a code or no issue is found there.
 */
export const describeCodeIssueAtPath = (
  survey: TSurvey,
  path: readonly (string | number)[],
  t: TFunction
): string | undefined => {
  if (path[0] !== "blocks" || path[2] !== "elements" || path.at(-1) !== "code") return undefined;
  const element = survey.blocks[path[1] as number]?.elements[path[3] as number];
  const entry = element ? getElementCodeIssues(survey).get(element.id) : undefined;
  if (!element || !entry) return undefined;

  const isAnswerCode = path.length === 7;
  const listKey = path[4] as TCodeListKey;
  const option = isAnswerCode
    ? (element as unknown as Record<string, { id: string }[] | undefined>)[listKey]?.[path[5] as number]
    : undefined;
  const issue = isAnswerCode
    ? option && entry.options.get(optionIssueKey(listKey, option.id))
    : entry.question;
  if (!issue) return undefined;
  const optionKind = listKey === "fields" ? "field" : "answer";
  return describeCodeIssue(
    issue,
    isAnswerCode ? optionKind : "question",
    t,
    getCodeClashLabel(survey, issue, t)
  );
};

export const describeReservedQuestionCode = (highest: number, t: TFunction): string =>
  t("workspace.surveys.edit.code_error_retired", { highest: `q${highest}` });

/**
 * The published lock's refusal, in the editor's words: what the lock keeps, grouped by kind and naming the
 * questions it was about (headline, else code, else id), instead of the server's English sentence with its
 * internal IDs. Literal `t()` calls, so the translation scanner sees every key.
 */
export const describeLockRefusal = (
  violations: readonly TPublishedLockViolation[],
  survey: TSurvey,
  t: TFunction
): string => {
  const explanation: Record<TPublishedLockViolationKind, (violation: TPublishedLockViolation) => string> = {
    question_code_changed: ({ highestQuestionNumber }) =>
      highestQuestionNumber === undefined
        ? t("workspace.surveys.edit.lock_explanation_code")
        : describeReservedQuestionCode(highestQuestionNumber, t),
    field_code_changed: () => t("workspace.surveys.edit.lock_explanation_code"),
    answer_code_changed: () => t("workspace.surveys.edit.lock_explanation_code"),
    question_type_changed: () => t("workspace.surveys.edit.lock_explanation_type"),
    option_text_changed: () => t("workspace.surveys.edit.lock_explanation_option_text"),
    option_text_emptied: () => t("workspace.surveys.edit.lock_explanation_option_text_emptied"),
    // ADR 0069: the one place the editor shows an earlier text.
    option_text_reused: (violation) =>
      t("workspace.surveys.edit.lock_explanation_option_text_reused", {
        text: violation.text ?? "",
        option: violation.otherOptionText ?? "",
      }),
    option_text_rename_limit: () =>
      t("workspace.surveys.edit.lock_explanation_option_text_rename_limit", {
        max: MAX_EARLIER_LABELS_PER_LANGUAGE,
      }),
    option_deleted: () => t("workspace.surveys.edit.lock_explanation_option_delete"),
    date_format_changed: () => t("workspace.surveys.edit.date_order_locked_with_responses"),
  };
  const questionName = (elementId: string): string => {
    for (const block of survey.blocks) {
      const element = block.elements.find((candidate) => candidate.id === elementId);
      if (!element) continue;
      return getTextContent(getLocalizedValue(element.headline, "default")) || getElementBadgeText(element);
    }
    return elementId;
  };

  const namesByExplanation = new Map<string, Set<string>>();
  for (const violation of violations) {
    const text = explanation[violation.kind](violation);
    const names = namesByExplanation.get(text) ?? new Set<string>();
    names.add(questionName(violation.elementId));
    namesByExplanation.set(text, names);
  }
  return [...namesByExplanation].map(([text, names]) => `${[...names].join(", ")}: ${text}`).join(" ");
};
