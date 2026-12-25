/**
 * The published lock (ADR 0020, GLOSSARY "Published").
 *
 * Once a survey has left draft (active, paused or completed; a scheduled survey is paused until its
 * publish date, so it counts) its question codes, field codes, answer codes, question types and option text are
 * locked (for a picture question, with its single or multiple selection), and an option that existed at launch
 * cannot be deleted. Responses store the label text, not an option ID, so the export finds an answer's option
 * by matching text; the lock keeps that match valid.
 *
 * A pure module over loosely typed input, like `./codes`, so the same function runs on the server in
 * every write path (`updateSurveyInternal`, v3 PATCH, block routes, MCP) and in the editor.
 *
 * The comparison is against the STORED survey, matched by element id and option id. The client's
 * `isDraft` flag is never read: it is the caller's claim, and the server only believes the stored rows.
 * Adding questions and options stays free. A new numeric question code must exceed the saved
 * maximum, since a gap may belong to a deleted question.
 * A code that is omitted is not a change (the write paths carry the stored one over by id).
 * The lock prevents accidents; it is not a security control (an API caller can revert to draft).
 *
 * ADR 0069: a save may name option texts the editor deliberately unlocked (`unlockedOptionTexts`). Those
 * may change to another non-empty text; the option keeps the replaced one as an earlier text
 * (`./earlier-labels`). No option may then take a text another option of its question has or had in that
 * language, since one stored answer would match both.
 */
import {
  MAX_EARLIER_LABELS_PER_LANGUAGE,
  type TEarlierLabels,
  type TOptionListKey,
  type TRecord,
  earlierTextsIn,
  isRecord,
  labelOf,
  nextEarlierLabels,
  normalizeOptionText,
} from "./earlier-labels";
import { type TQuestionCodeHistory, questionCodeNumber } from "./fill-missing-codes";

export type TPublishedLockViolationKind =
  | "question_code_changed"
  | "answer_code_changed"
  | "field_code_changed"
  | "question_type_changed"
  | "option_text_changed"
  | "option_text_emptied"
  | "option_text_reused"
  | "option_text_rename_limit"
  | "option_deleted"
  | "date_format_changed";

export type TPublishedLockViolation = {
  kind: TPublishedLockViolationKind;
  /** Path in the NEXT survey, e.g. `["blocks", 0, "elements", 1, "choices", 2, "code"]`. A deleted option is reported at its list. */
  path: (string | number)[];
  elementId: string;
  /** Only for a new question code in the range reserved by a published survey. */
  highestQuestionNumber?: number;
  /** The option, row or column the violation is about. */
  optionId?: string;
  /** Only for the option text kinds: the language key (`default`, `de`, ...) whose text changed. */
  languageCode?: string;
  /** Only for `option_text_reused`: the text another option of the question has or had. */
  text?: string;
  /** Only for `option_text_reused`: that other option's current text in the same language. */
  otherOptionText?: string;
  /** Only for `option_text_changed`: the `unlockedOptionTexts` entry that lets this text change. */
  unlock?: TUnlockedOptionText;
  message: string;
};

/**
 * Stable marker at the start of the message when a save is refused by the lock. Clients (the editor's
 * save toast) key off it instead of the wording, as with `RESPONSE_ALREADY_FINISHED_ERROR_CODE`.
 */
export const PUBLISHED_SURVEY_LOCKED_ERROR_CODE = "published_survey_locked";

export type TPublishedLockStoredSurvey = TQuestionCodeHistory & {
  blocks: readonly unknown[];
};

export type TPublishedLockNextSurvey = {
  blocks: readonly unknown[];
};

/** One option text an editor deliberately unlocked: the option of `list` in question `elementId`, in `language`. */
export type TUnlockedOptionText = {
  elementId: string;
  list: TOptionListKey;
  optionId: string;
  /** The label key: `default` for the default language, otherwise the language code. */
  language: string;
};

export type TPublishedLockOptions = {
  unlockedOptionTexts?: readonly TUnlockedOptionText[];
};

const unlockKey = ({ elementId, list, optionId, language }: TUnlockedOptionText): string =>
  JSON.stringify([elementId, list, optionId, language]);

/** Whether two unlock entries name the same option text. The one comparison the lock and the editor share. */
export const isSameUnlockedOptionText = (a: TUnlockedOptionText, b: TUnlockedOptionText): boolean =>
  unlockKey(a) === unlockKey(b);

const OPTION_LISTS = [
  { key: "choices", noun: "option" },
  { key: "rows", noun: "row" },
  { key: "columns", noun: "column" },
] as const satisfies readonly { key: TOptionListKey; noun: string }[];

type TLocatedElement = { raw: TRecord; id: string; blockIndex: number; elementIndex: number };

const collectElements = (blocks: readonly unknown[]): Map<string, TLocatedElement> => {
  const elements = new Map<string, TLocatedElement>();
  blocks.forEach((block, blockIndex) => {
    if (!isRecord(block) || !Array.isArray(block.elements)) return;
    block.elements.forEach((raw: unknown, elementIndex: number) => {
      if (isRecord(raw) && typeof raw.id === "string" && !elements.has(raw.id)) {
        elements.set(raw.id, { raw, id: raw.id, blockIndex, elementIndex });
      }
    });
  });
  return elements;
};

const optionsOf = (element: TRecord, key: string): TRecord[] =>
  Array.isArray(element[key]) ? element[key].filter(isRecord) : [];

const codeOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * A code that is left out is not a change: the write paths carry the stored code over by id when a
 * client (an older one, the v1 API) sends an element or option back without it (ENG-6782). Only a
 * different value is a violation.
 */
const isCodeChange = (storedCode: string, nextCode: unknown): boolean => {
  const next = codeOf(nextCode);
  return next !== undefined && next !== storedCode;
};

type TOptionList = (typeof OPTION_LISTS)[number];

const indexOptionsById = (options: TRecord[]): Map<string, number> => {
  const indexById = new Map<string, number>();
  options.forEach((option, index) => {
    if (typeof option.id === "string" && !indexById.has(option.id)) indexById.set(option.id, index);
  });
  return indexById;
};

const checkOptionCode = (
  storedOption: TRecord,
  nextOption: TRecord,
  context: { optionId: string; elementId: string; noun: string; optionPath: (string | number)[] }
): TPublishedLockViolation[] => {
  const storedCode = codeOf(storedOption.code);
  if (storedCode === undefined || !isCodeChange(storedCode, nextOption.code)) return [];
  const { optionId, elementId, noun, optionPath } = context;
  return [
    {
      kind: "answer_code_changed",
      path: [...optionPath, "code"],
      elementId,
      optionId,
      message: `The answer code "${storedCode}" of ${noun} "${optionId}" in question "${elementId}" cannot be changed after the survey is published.`,
    },
  ];
};

type TOptionContext = {
  optionId: string;
  elementId: string;
  list: TOptionList;
  optionPath: (string | number)[];
  unlocked: ReadonlySet<string>;
};

const languageName = (languageCode: string): string =>
  languageCode === "default" ? "default-language" : languageCode;

const checkOptionLabels = (
  storedOption: TRecord,
  nextOption: TRecord,
  context: TOptionContext
): TPublishedLockViolation[] => {
  const { optionId, elementId, list, optionPath, unlocked } = context;
  const nextLabel = labelOf(nextOption);
  const violations: TPublishedLockViolation[] = [];
  let earlier: TEarlierLabels | undefined;
  for (const [languageCode, storedText] of Object.entries(labelOf(storedOption))) {
    // An empty translation matched no answer, so filling it in cannot orphan one.
    if (storedText.trim() === "" || nextLabel[languageCode] === storedText) continue;
    const path = [...optionPath, "label", languageCode];
    const nextText = nextLabel[languageCode];
    const unlock: TUnlockedOptionText = { elementId, list: list.key, optionId, language: languageCode };
    const isUnlocked = unlocked.has(unlockKey(unlock));
    if (isUnlocked && (typeof nextText !== "string" || nextText.trim() === "")) {
      // Unlocked, but an option needs a text to be answered by: the fix is the text, not another unlock.
      violations.push({
        kind: "option_text_emptied",
        path,
        elementId,
        optionId,
        languageCode,
        message: `The ${languageName(languageCode)} text of ${list.noun} "${optionId}" in question "${elementId}" is unlocked but empty: give it the text it changes to.`,
      });
      continue;
    }

    if (!isUnlocked) {
      violations.push({
        kind: "option_text_changed",
        path,
        elementId,
        optionId,
        languageCode,
        unlock,
        message: `The ${languageName(languageCode)} text of ${list.noun} "${optionId}" in question "${elementId}" cannot be changed after the survey is published.`,
      });
      continue;
    }

    earlier ??= nextEarlierLabels(storedOption, nextOption, true);
    const earlierCount = earlierTextsIn(earlier, languageCode).length;
    if (earlierCount > MAX_EARLIER_LABELS_PER_LANGUAGE) {
      violations.push({
        kind: "option_text_rename_limit",
        path,
        elementId,
        optionId,
        languageCode,
        message: `The ${languageName(languageCode)} text of ${list.noun} "${optionId}" in question "${elementId}" has been changed ${MAX_EARLIER_LABELS_PER_LANGUAGE} times, the most a published survey keeps.`,
      });
    }
  }
  return violations;
};

/**
 * ADR 0069: a text this save gives an option (a changed one, or any text of a new option) must not be a
 * current or earlier text of another option of the same list in that language. Texts the save leaves
 * as they were are not checked, so a survey that already has a clash stays editable.
 */
const checkOptionTextReuse = (
  storedOptions: TRecord[],
  nextOptions: TRecord[],
  context: { elementId: string; list: TOptionList; listPath: (string | number)[] }
): TPublishedLockViolation[] => {
  const { elementId, list, listPath } = context;
  const storedById = new Map<string, TRecord>();
  for (const option of storedOptions) {
    if (typeof option.id === "string" && !storedById.has(option.id)) storedById.set(option.id, option);
  }

  // Every text each option will have once saved, current and earlier, per language.
  const texts = nextOptions.map((option) => {
    const stored = typeof option.id === "string" ? storedById.get(option.id) : undefined;
    const byLanguage = new Map<string, Map<string, "current" | "earlier">>();
    const add = (language: string, text: string, kind: "current" | "earlier") => {
      if (text.trim() === "") return;
      const known = byLanguage.get(language) ?? new Map<string, "current" | "earlier">();
      if (!known.has(normalizeOptionText(text))) known.set(normalizeOptionText(text), kind);
      byLanguage.set(language, known);
    };
    for (const [language, text] of Object.entries(labelOf(option))) add(language, text, "current");
    for (const [language, earlierTexts] of Object.entries(nextEarlierLabels(stored, option, true))) {
      for (const text of earlierTexts) add(language, text, "earlier");
    }
    return { option, stored, byLanguage };
  });

  const violations: TPublishedLockViolation[] = [];
  texts.forEach(({ option, stored }, index) => {
    if (typeof option.id !== "string") return;
    const storedLabel = stored ? labelOf(stored) : {};
    for (const [languageCode, text] of Object.entries(labelOf(option))) {
      if (text.trim() === "" || (stored && storedLabel[languageCode] === text)) continue;
      const normalized = normalizeOptionText(text);
      const clash = texts.find(
        (other, otherIndex) => otherIndex !== index && other.byLanguage.get(languageCode)?.has(normalized)
      );
      if (!clash) continue;
      const otherId = typeof clash.option.id === "string" ? clash.option.id : "?";
      const otherLabel = labelOf(clash.option);
      const otherOptionText = otherLabel[languageCode] || otherLabel.default || otherId;
      const how = clash.byLanguage.get(languageCode)?.get(normalized) === "earlier" ? "an earlier" : "the";
      violations.push({
        kind: "option_text_reused",
        path: [...listPath, index, "label", languageCode],
        elementId,
        optionId: option.id,
        languageCode,
        text,
        otherOptionText,
        message: `"${text}" is ${how} ${languageName(languageCode)} text of ${list.noun} "${otherId}" in question "${elementId}", so ${list.noun} "${option.id}" cannot use it: answers given with it would match both.`,
      });
    }
  });
  return violations;
};

const checkOptionList = (
  stored: TLocatedElement,
  next: TLocatedElement,
  list: TOptionList,
  unlocked: ReadonlySet<string>
): TPublishedLockViolation[] => {
  const violations: TPublishedLockViolation[] = [];
  const nextOptions = optionsOf(next.raw, list.key);
  const nextIndexById = indexOptionsById(nextOptions);
  const listPath = ["blocks", next.blockIndex, "elements", next.elementIndex, list.key];

  for (const storedOption of optionsOf(stored.raw, list.key)) {
    if (typeof storedOption.id !== "string") continue;
    const optionId = storedOption.id;
    const nextIndex = nextIndexById.get(optionId);

    if (nextIndex === undefined) {
      violations.push({
        kind: "option_deleted",
        path: listPath,
        elementId: next.id,
        optionId,
        message: `The ${list.noun} "${optionId}" of question "${next.id}" existed when the survey was published and cannot be deleted.`,
      });
      continue;
    }

    const nextOption = nextOptions[nextIndex];
    const optionPath = [...listPath, nextIndex];
    violations.push(
      ...checkOptionCode(storedOption, nextOption, {
        optionId,
        elementId: next.id,
        noun: list.noun,
        optionPath,
      }),
      ...checkOptionLabels(storedOption, nextOption, {
        optionId,
        elementId: next.id,
        list,
        optionPath,
        unlocked,
      })
    );
  }

  violations.push(
    ...checkOptionTextReuse(optionsOf(stored.raw, list.key), nextOptions, {
      elementId: next.id,
      list,
      listPath,
    })
  );

  return violations;
};

/** A form field's code is a question code for one field: locked, while its label, order and settings stay free. */
const checkFieldCodes = (stored: TLocatedElement, next: TLocatedElement): TPublishedLockViolation[] => {
  const nextFields = optionsOf(next.raw, "fields");
  const nextIndexById = indexOptionsById(nextFields);
  return optionsOf(stored.raw, "fields").flatMap((storedField): TPublishedLockViolation[] => {
    const storedCode = codeOf(storedField.code);
    const nextIndex = typeof storedField.id === "string" ? nextIndexById.get(storedField.id) : undefined;
    // Deleting a form field stays allowed, as deleting a question does.
    if (storedCode === undefined || nextIndex === undefined) return [];
    if (!isCodeChange(storedCode, nextFields[nextIndex].code)) return [];
    return [
      {
        kind: "field_code_changed",
        path: ["blocks", next.blockIndex, "elements", next.elementIndex, "fields", nextIndex, "code"],
        elementId: next.id,
        optionId: storedField.id as string,
        message: `The field code "${storedCode}" in question "${next.id}" cannot be changed after the survey is published.`,
      },
    ];
  });
};

const checkNewQuestionCodes = (
  storedElements: ReadonlyMap<string, TLocatedElement>,
  nextElements: ReadonlyMap<string, TLocatedElement>,
  highest: number
): TPublishedLockViolation[] => {
  const violations: TPublishedLockViolation[] = [];
  for (const { id, raw, blockIndex, elementIndex } of nextElements.values()) {
    // Existing codes are checked below. An older question with no code still needs a fresh one.
    if (codeOf(storedElements.get(id)?.raw.code) !== undefined) continue;
    const number = questionCodeNumber(raw.code);
    if (number !== undefined && number <= highest) {
      violations.push({
        kind: "question_code_changed",
        path: ["blocks", blockIndex, "elements", elementIndex, "code"],
        elementId: id,
        highestQuestionNumber: highest,
        message: `Question "${id}" needs a question code above q${highest} or a custom name. Omit the code to assign it automatically.`,
      });
    }
  }

  return violations;
};

/**
 * Every way `next` breaks the published lock of `stored`. Empty when the stored survey is a draft.
 * Matches by element id and option id, so reordering and moving between blocks are not violations.
 */
export const getPublishedLockViolations = (
  stored: TPublishedLockStoredSurvey,
  next: TPublishedLockNextSurvey,
  options: TPublishedLockOptions = {}
): TPublishedLockViolation[] => {
  if (stored.status === "draft") return [];

  const unlocked = new Set((options.unlockedOptionTexts ?? []).map((entry) => unlockKey(entry)));

  const nextElements = collectElements(next.blocks);
  const storedElements = collectElements(stored.blocks);
  const violations = checkNewQuestionCodes(storedElements, nextElements, stored.highestQuestionNumber ?? 0);

  for (const storedElement of storedElements.values()) {
    const nextElement = nextElements.get(storedElement.id);
    // A deleted question takes its options with it; deleting questions stays allowed.
    if (!nextElement) continue;

    const elementPath = ["blocks", nextElement.blockIndex, "elements", nextElement.elementIndex];

    if (storedElement.raw.type !== nextElement.raw.type) {
      violations.push({
        kind: "question_type_changed",
        path: [...elementPath, "type"],
        elementId: nextElement.id,
        message: `The type of question "${nextElement.id}" cannot be changed after the survey is published.`,
      });
      continue;
    }

    // A picture question's selection mode is part of its type: multi to single makes the export keep the
    // first pick only, single to multi turns one column into one per image.
    if (
      storedElement.raw.type === "pictureSelection" &&
      (storedElement.raw.allowMulti === true) !== (nextElement.raw.allowMulti === true)
    ) {
      violations.push({
        kind: "question_type_changed",
        path: [...elementPath, "allowMulti"],
        elementId: nextElement.id,
        message: `The selection mode (single or multiple) of question "${nextElement.id}" cannot be changed after the survey is published.`,
      });
    }

    const storedCode = codeOf(storedElement.raw.code);
    if (storedCode !== undefined && isCodeChange(storedCode, nextElement.raw.code)) {
      violations.push({
        kind: "question_code_changed",
        path: [...elementPath, "code"],
        elementId: nextElement.id,
        message: `The question code "${storedCode}" of question "${nextElement.id}" cannot be changed after the survey is published.`,
      });
    }

    for (const list of OPTION_LISTS) {
      violations.push(...checkOptionList(storedElement, nextElement, list, unlocked));
    }

    violations.push(...checkFieldCodes(storedElement, nextElement));
  }

  return violations;
};

/**
 * ENG-3944: once a survey has responses, the order (`format`) of a date question it already stored is locked.
 * Answers saved before the Dropdowns display type are read in that order, so changing it would show them as
 * different dates. Unlike the published lock this one keys on responses, not on the status, so it runs on
 * drafts too; the caller decides whether the survey has any, and only needs to ask when this list is not
 * empty. The display type stays free: it does not change how a stored answer is read.
 */
export const getDateFormatLockViolations = (
  stored: TPublishedLockNextSurvey,
  next: TPublishedLockNextSurvey
): TPublishedLockViolation[] => {
  // A draft save may leave `blocks` out, which keeps the stored ones: nothing about the order changes.
  const nextBlocks: unknown = next.blocks;
  if (!Array.isArray(nextBlocks)) return [];
  const nextElements = collectElements(nextBlocks);
  const violations: TPublishedLockViolation[] = [];

  for (const storedElement of collectElements(stored.blocks).values()) {
    const nextElement = nextElements.get(storedElement.id);
    if (storedElement.raw.type !== "date" || nextElement?.raw.type !== "date") continue;
    if (nextElement.raw.format === storedElement.raw.format) continue;
    violations.push({
      kind: "date_format_changed",
      path: ["blocks", nextElement.blockIndex, "elements", nextElement.elementIndex, "format"],
      elementId: nextElement.id,
      message: `The order of date question "${nextElement.id}" cannot be changed once the survey has responses: older answers would show as different dates.`,
    });
  }

  return violations;
};

/** The refusal message for the non-v3 write paths: the marker, then one sentence per violation. */
export const describePublishedLockViolations = (violations: readonly TPublishedLockViolation[]): string =>
  `${PUBLISHED_SURVEY_LOCKED_ERROR_CODE}: ${violations.map((violation) => violation.message).join(" ")}`;

/** The details of a refusal message, without the marker; `null` when the message is not a lock refusal. */
export const parsePublishedLockErrorMessage = (message: string): string | null => {
  const prefix = `${PUBLISHED_SURVEY_LOCKED_ERROR_CODE}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : null;
};
