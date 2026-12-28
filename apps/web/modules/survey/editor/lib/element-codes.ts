import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import {
  ANSWER_CODE_MAX_LENGTH,
  FIELD_CODE_MAX_LENGTH,
  QUESTION_CODE_MAX_LENGTH,
  TCodeIssue,
  validateSurveyCodes,
} from "@formbricks/types/surveys/codes";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { collectDeclaredFieldNames } from "@formbricks/types/surveys/declared-field-guard";
import { TSurveyElement, type TSurveyFormField } from "@formbricks/types/surveys/elements";
import { DEFAULT_FIELD_CODE_NUMBER_PATTERN } from "@formbricks/types/surveys/form-fields";
import { TSurvey } from "@formbricks/types/surveys/types";

/**
 * Editor-side view of question codes and answer codes (ADR 0021, GLOSSARY "Recoding and exports").
 * The rules live in `@formbricks/types/surveys/codes`; this module only places each issue on the
 * field, question and block that shows it, and builds the updates the Recode section sends.
 */

export type TOptionListKey = "choices" | "rows" | "columns";
/** The lists whose entries carry a code: the option lists, and the fields of a Form fields question. */
export type TCodeListKey = TOptionListKey | "fields";
/** What a code names, which decides its length limit: a question, one of its answers, or a form field. */
export type TCodeKind = "question" | "answer" | "field";

export type TElementCodeIssues = {
  question?: TCodeIssue;
  /** Keyed by `optionIssueKey(list, optionId)`. */
  options: Map<string, TCodeIssue>;
};

export const optionIssueKey = (list: TCodeListKey, optionId: string): string => `${list}:${optionId}`;

type TCodedOption = { id: string; code?: string; label?: unknown; imageUrl?: string };

const OPTION_LISTS_BY_TYPE: Record<string, readonly TCodeListKey[]> = {
  multipleChoiceSingle: ["choices"],
  multipleChoiceMulti: ["choices"],
  ranking: ["choices"],
  pictureSelection: ["choices"],
  matrix: ["rows", "columns"],
  formFields: ["fields"],
};

/** The lists of an element whose entries carry an answer or field code. Scale questions have none. */
export const getOptionCodeLists = (
  element: TSurveyElement
): { key: TCodeListKey; options: TCodedOption[] }[] =>
  (OPTION_LISTS_BY_TYPE[element.type] ?? []).map((key) => ({
    key,
    options: (element as unknown as Record<string, TCodedOption[] | undefined>)[key] ?? [],
  }));

/** Whether the element has a question code at all: every answerable element, not CTA. */
export const hasQuestionCode = (element: TSurveyElement): boolean =>
  element.type !== TSurveyElementTypeEnum.CTA;

/**
 * A clash between two questions is reported on the later one only. The earlier one is marked too, with the
 * clash pointing back, so the author sees both sides and the block of either one reads as needing attention.
 */
const markEarlierSide = (
  result: Map<string, TElementCodeIssues>,
  issue: TCodeIssue,
  laterElementId: string
): void => {
  const isQuestionClash = issue.kind === "duplicate_question_code" || issue.kind === "clashes_export_column";
  if (!isQuestionClash || !issue.clashesWith) return;
  const earlier: TElementCodeIssues = result.get(issue.clashesWith) ?? { options: new Map() };
  earlier.question ??= { ...issue, clashesWith: laterElementId };
  result.set(issue.clashesWith, earlier);
};

const issueCache = new WeakMap<object, ReadonlyMap<string, TElementCodeIssues>>();

/**
 * Every code issue of the survey, grouped per element id. Survey snapshots are immutable, so the
 * result is cached on the object: each card of a re-render asks about the same two snapshots.
 */
export const getElementCodeIssues = (survey: TSurvey): ReadonlyMap<string, TElementCodeIssues> => {
  const cached = issueCache.get(survey);
  if (cached) return cached;

  const result = new Map<string, TElementCodeIssues>();
  for (const issue of validateSurveyCodes({
    blocks: survey.blocks,
    // The working copy's rows, as the server reads them: the legacy keys are forwarded untouched from mount
    // and lag behind an Embedded Data card edit, so a new clash would only fail the autosave.
    embeddedDataNames: collectDeclaredFieldNames(survey),
  })) {
    const [, blockIdx, , elementIdx, listKey, optionIdx] = issue.path;
    const element = survey.blocks[blockIdx as number]?.elements[elementIdx as number];
    if (!element) continue;

    const entry: TElementCodeIssues = result.get(element.id) ?? { options: new Map() };
    if (listKey === "code" || listKey === undefined) {
      entry.question = issue;
      markEarlierSide(result, issue, element.id);
    } else {
      const option = getOptionCodeLists(element).find((list) => list.key === listKey)?.options[
        optionIdx as number
      ];
      if (option) entry.options.set(optionIssueKey(listKey as TCodeListKey, option.id), issue);
    }
    result.set(element.id, entry);
  }

  issueCache.set(survey, result);
  return result;
};

/** Ids of the elements that have a code problem, for the red question and block state. */
export const getInvalidCodeElementIds = (survey: TSurvey): ReadonlySet<string> =>
  new Set(getElementCodeIssues(survey).keys());

/**
 * A string that differs exactly when what a block's cards show about codes differs. The memoized
 * block card compares it, so a clash caused by an edit in another block still re-renders this one.
 */
export const getBlockCodeIssueKey = (survey: TSurvey, block: TSurveyBlock): string => {
  const issues = getElementCodeIssues(survey);
  return block.elements
    .flatMap((element) => {
      const entry = issues.get(element.id);
      if (!entry) return [];
      const issueKey = (issue: TCodeIssue) =>
        `${issue.kind}:${issue.reason ?? ""}:${issue.clashesWith ?? ""}`;
      return [
        `${element.id}|${entry.question ? issueKey(entry.question) : ""}|${[...entry.options]
          .map(([key, issue]) => `${key}=${issueKey(issue)}`)
          .join(",")}`,
      ];
    })
    .join(";");
};

export const CODE_MAX_LENGTH: Record<TCodeKind, number> = {
  question: QUESTION_CODE_MAX_LENGTH,
  answer: ANSWER_CODE_MAX_LENGTH,
  field: FIELD_CODE_MAX_LENGTH,
};

/**
 * What typing in a code field turns into: lowercase, spaces to `_`, anything but letters, digits and `_`
 * dropped, cut to the length limit. What this cannot settle (a duplicate, a reserved word, a leading digit,
 * `__`) is left for the validator's red error. `changed` says whether the text differs from what was typed.
 */
export const normalizeCode = (raw: string, kind: TCodeKind): { value: string; changed: boolean } => {
  const maxLength = CODE_MAX_LENGTH[kind];
  const value = raw
    .toLowerCase()
    .replaceAll(/\s+/g, "_")
    .replaceAll(/[^a-z0-9_]/g, "")
    .slice(0, maxLength);
  return { value, changed: value !== raw };
};

/** A code field's text while it has focus, and whether any keystroke since focus had to be tidied. */
export type TCodeDraft = { value: string; wasNormalized: boolean };

/**
 * One keystroke in a code field. Once a keystroke since focus was tidied, the draft stays marked until
 * the field loses focus (the caller drops the draft then), so the "Changed to …" note does not vanish on
 * the next keystroke that needed no tidying.
 */
export const typeCode = (draft: TCodeDraft | null, raw: string, kind: TCodeKind): TCodeDraft => {
  const { value, changed } = normalizeCode(raw, kind);
  return { value, wasNormalized: Boolean(draft?.wasNormalized) || changed };
};

/** What the "Changed to …" note names: the current value once a keystroke was tidied, else null. */
export const getCodeChangedNote = (draft: TCodeDraft | null): string | null =>
  draft?.wasNormalized && draft.value !== "" ? draft.value : null;

/** The number a field code ends in when it is the default one of its question (`q5_2` of `q5`), else null. */
const getDefaultFieldNumber = (fieldCode: string | undefined, questionCode: string): string | null => {
  const prefix = `${questionCode}_`;
  if (!fieldCode?.startsWith(prefix)) return null;
  const position = fieldCode.slice(prefix.length);
  return DEFAULT_FIELD_CODE_NUMBER_PATTERN.test(position) ? position : null;
};

/**
 * The empty string means "not coded yet". The editor's write path (`withFilledCodes`, ENG-6782)
 * then gives the question its default code at once, so clearing a code is how you ask for the default.
 *
 * The default field codes of a Form fields question are made from its code, so they follow it: `q5_1`
 * becomes `contact_1`. One the author typed stays.
 */
export const setElementCode = (
  element: TSurveyElement,
  value: string
): { code: string | undefined; fields?: TSurveyFormField[] } => {
  const code = value === "" ? undefined : value;
  if (element.type !== TSurveyElementTypeEnum.FormFields) return { code };

  const previousCode = element.code;
  if (previousCode === undefined) return { code };
  return {
    code,
    fields: element.fields.map((field) => {
      const position = getDefaultFieldNumber(field.code, previousCode);
      if (position === null) return field;
      return { ...field, code: code === undefined ? undefined : `${code}_${position}` };
    }),
  };
};

export const setOptionCode = (
  element: TSurveyElement,
  list: TCodeListKey,
  optionId: string,
  value: string
): Partial<Record<TCodeListKey, TCodedOption[]>> => {
  const options = getOptionCodeLists(element).find((entry) => entry.key === list)?.options ?? [];
  return {
    [list]: options.map((option) =>
      option.id === optionId ? { ...option, code: value === "" ? undefined : value } : option
    ),
  };
};

/**
 * "Reset all": drops the question code and every answer code of one question. The editor's write
 * path fills each one with the next default (`q<n>`, 1..n), so a reset question is recoded, not blank.
 */
export const resetElementCodes = (
  element: TSurveyElement
): { code: undefined } & Partial<Record<TCodeListKey, TCodedOption[]>> => {
  const lists = Object.fromEntries(
    getOptionCodeLists(element).map(({ key, options }) => [
      key,
      options.map((option) => ({ ...option, code: undefined })),
    ])
  );
  return { code: undefined, ...lists };
};
