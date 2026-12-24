import {
  type TCodeIssue,
  validateAnswerCodeFormat,
  validateQuestionCodeFormat,
  validateSurveyCodes,
} from "@formbricks/types/surveys/codes";
import { fillMissingCodes } from "@formbricks/types/surveys/fill-missing-codes";
import { FORBIDDEN_IDS } from "@formbricks/types/surveys/validation";
import type { TDraftChoice, TSurveyImportDraftElement } from "./draft";
import { isObjectMemberName } from "./id-registry";
import type { TSurveyImportPipelineIssue } from "./report";

/**
 * Codes from a file (ADR 0106): a Qualtrics or document import puts the label the file gives a
 * question (`Q1a`) into its question code and the codes it gives options (`RecodeValues`, `1` in
 * `1 = Yes`) into answer codes, cleaned up. What can't be kept — invalid, taken, or refused by the
 * survey's own code checks — falls back to the default code (`fillMissingCodes`) and gets a report line,
 * so an import never builds a survey that can't save.
 *
 * Labels and option codes are untrusted file text (a document's pass through an AI): they only become
 * codes after the code validators, and the whole draft passes `validateSurveyCodes`.
 */

/** Longest label cleaned: anything longer can't make a valid code, and the work stays bounded. */
const MAX_LABEL_CHARS = 200;
const MAX_GATE_ROUNDS = 3;
const FORBIDDEN_NAMES: ReadonlySet<string> = new Set(FORBIDDEN_IDS.map((id) => id.toLowerCase()));

/** `value` without the underscores it starts or ends with. A scan, not a regex: linear on any input. */
const trimUnderscores = (value: string): string => {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "_") start += 1;
  while (end > start && value[end - 1] === "_") end -= 1;
  return value.slice(start, end);
};

/**
 * A file label as a code: lowercased and trimmed, each run of spaces, `.` and `-` turned into `_`,
 * leading and trailing `_` dropped. Nothing is ever added: `Q1.a` → `q1_a`, `1. Age` → `1_age` (which
 * the question code check then refuses).
 */
export const cleanImportCode = (label: string): string =>
  trimUnderscores(
    label
      .slice(0, MAX_LABEL_CHARS)
      .trim()
      .toLowerCase()
      .replaceAll(/[\s.-]+/g, "_")
  );

/** A name a code must never be, though the format admits it: reserved ids and `Object.prototype` members. */
const isReservedName = (code: string): boolean => FORBIDDEN_NAMES.has(code) || isObjectMemberName(code);

/** The question code a file label gives, or `null` when the cleaned label is not a valid one. */
export const questionCodeFromLabel = (label: string): string | null => {
  const code = cleanImportCode(label);
  return validateQuestionCodeFormat(code) === null && !isReservedName(code) ? code : null;
};

/**
 * The answer code a file's option code gives, or `null` when it is not a valid one. A value starting
 * with `-` (`-99`, `--1`, `-.5`) is refused rather than cleaned into `99`: dropping a sign would change
 * what it means.
 */
export const answerCodeFromValue = (value: string): string | null => {
  if (value.slice(0, MAX_LABEL_CHARS).trimStart().startsWith("-")) return null;
  const code = cleanImportCode(value);
  return validateAnswerCodeFormat(code) === null && !isReservedName(code) ? code : null;
};

/** What the file says about one element's codes. */
export interface TImportCodeSource {
  questionRef: string;
  /** The question as report lines name it. */
  questionTag: string;
  /** The label the file gives the question, `null` when it gives none. */
  label: string | null;
  /** Option id → the code the file gives that option, as written. */
  answerCodes: ReadonlyMap<string, string>;
}

/** The option lists answer codes from a file go on. A matrix's rows keep their default codes. */
const ANSWER_CODE_LISTS = ["choices", "columns"] as const;
type TAnswerCodeList = (typeof ANSWER_CODE_LISTS)[number];

const optionList = (element: TSurveyImportDraftElement, key: TAnswerCodeList): TDraftChoice[] | undefined => {
  const list = (element as Partial<Record<TAnswerCodeList, TDraftChoice[]>>)[key];
  return Array.isArray(list) ? list : undefined;
};

/** Why a label was not kept: no valid code, taken by another name, or dropped by the safety net. */
type TLabelCause = "invalid" | "taken" | "reset";

interface TNotKept {
  labelCause?: TLabelCause;
  /** Option codes not kept, in the order they were met. */
  values: { key: TAnswerCodeList; optionId: string; value: string }[];
}

const answerKey = (elementId: string, key: string, optionId: string): string =>
  `${elementId}\u0000${key}\u0000${optionId}`;

class ImportCodeAssigner<TBlock extends { elements: TSurveyImportDraftElement[] }> {
  private readonly notKept = new Map<string, TNotKept>();
  /** Elements whose question code, and options whose answer code, came from the file (value kept). */
  private readonly fileQuestionCodes = new Set<string>();
  private readonly fileAnswerCodes = new Map<string, string>();

  constructor(
    private readonly embeddedDataNames: readonly string[],
    private readonly sources: ReadonlyMap<string, TImportCodeSource>
  ) {}

  run(blocks: readonly TBlock[]): { blocks: TBlock[]; issues: TSurveyImportPipelineIssue[] } {
    let current = fillMissingCodes(this.withFileCodes(blocks), this.embeddedDataNames);
    for (let round = 0; round < MAX_GATE_ROUNDS; round += 1) {
      const dropped = this.dropRefusedCodes(current);
      if (dropped === null) break;
      current = fillMissingCodes(dropped, this.embeddedDataNames);
    }
    const unclashed = this.dropOtherTextClashes(current);
    if (unclashed) current = fillMissingCodes(unclashed, this.embeddedDataNames);
    // The safety net: a draft the checks still refuse keeps none of the file's codes, as imports did
    // before ADR 0106, so it always saves.
    if (validateSurveyCodes({ blocks: current, embeddedDataNames: this.embeddedDataNames }).length > 0) {
      current = fillMissingCodes(this.withoutFileCodes(current), this.embeddedDataNames);
    }
    const issues = current.flatMap((block) => block.elements.flatMap((element) => this.issueFor(element)));
    return { blocks: current, issues: foldInvalidLabels(issues) };
  }

  private note(elementId: string): TNotKept {
    const existing = this.notKept.get(elementId);
    if (existing) return existing;
    const created: TNotKept = { values: [] };
    this.notKept.set(elementId, created);
    return created;
  }

  /** The file's codes that are valid and free, on a copy of the blocks; the rest are noted. */
  private withFileCodes(blocks: readonly TBlock[]): TBlock[] {
    const taken = new Set(this.embeddedDataNames.map((name) => name.toLowerCase()));
    for (const block of blocks) for (const element of block.elements) taken.add(element.id.toLowerCase());

    return blocks.map((block) => ({
      ...block,
      elements: block.elements.map((element) => {
        const source = this.sources.get(element.id);
        if (!source || element.type === "cta") return element;
        let coded = this.withQuestionCode(element, source, taken);
        for (const key of ANSWER_CODE_LISTS) coded = this.withAnswerCodes(coded, source, key);
        return coded;
      }),
    }));
  }

  private withQuestionCode(
    element: TSurveyImportDraftElement,
    source: TImportCodeSource,
    taken: Set<string>
  ): TSurveyImportDraftElement {
    if (source.label === null) return element;
    const code = questionCodeFromLabel(source.label);
    if (code === null || taken.has(code)) {
      this.note(element.id).labelCause = code === null ? "invalid" : "taken";
      return element;
    }
    taken.add(code);
    this.fileQuestionCodes.add(element.id);
    return { ...element, code };
  }

  /** The first option with a code keeps it within its list; an invalid or repeated one is noted. */
  private withAnswerCodes(
    element: TSurveyImportDraftElement,
    source: TImportCodeSource,
    key: TAnswerCodeList
  ): TSurveyImportDraftElement {
    const options = optionList(element, key);
    if (!options) return element;
    const used = new Set<string>();
    const coded = options.map((option) => {
      const value = source.answerCodes.get(option.id);
      if (value === undefined) return option;
      const code = answerCodeFromValue(value);
      if (code === null || used.has(code)) {
        this.note(element.id).values.push({ key, optionId: option.id, value });
        return option;
      }
      used.add(code);
      this.fileAnswerCodes.set(answerKey(element.id, key, option.id), value);
      return { ...option, code };
    });
    return { ...element, [key]: coded };
  }

  /**
   * The blocks without a file code equal to Other's code plus `_text` in a multi select, or `null` when
   * there is none: the export would give the option and Other's text the same column. Run after the
   * defaults are filled, since Other may get its code there. `validateSurveyCodes` checks only across
   * questions.
   */
  private dropOtherTextClashes(blocks: TBlock[]): TBlock[] | null {
    let dropped = false;
    const next = blocks.map((block) => ({
      ...block,
      elements: block.elements.map((element) => {
        if (element.type !== "multipleChoiceMulti") return element;
        const otherCode = element.choices.find((option) => option.id === "other")?.code;
        if (otherCode === undefined) return element;
        const choices = element.choices.map((option) => {
          if (option.code !== `${otherCode}_text`) return option;
          const refused = this.refuseAnswerCode(element, "choices", option.id);
          if (refused.length === 0) return option;
          dropped = true;
          const { code: _code, ...rest } = option;
          return rest;
        });
        return { ...element, choices };
      }),
    }));
    return dropped ? next : null;
  }

  /**
   * The blocks without the file codes `validateSurveyCodes` refuses (an Embedded Data name, a derived
   * export column, …), noted, or `null` when it refuses none of the file's. A default code is never
   * dropped, since refilling would only give it back: the file's code on the other side of the clash is.
   */
  private dropRefusedCodes(blocks: TBlock[]): TBlock[] | null {
    const elements = blocks.flatMap((block) => block.elements);
    const dropped = new Set<string>();
    for (const problem of validateSurveyCodes({ blocks, embeddedDataNames: this.embeddedDataNames })) {
      const [, blockIndex, , elementIndex, ...rest] = problem.path;
      const element = blocks[Number(blockIndex)]?.elements[Number(elementIndex)];
      if (!element) continue;
      const other = elements.find((candidate) => candidate.id === problem.clashesWith);
      for (const key of this.refuseFileCodes(element, other, problem, rest)) dropped.add(key);
    }
    if (dropped.size === 0) return null;
    return blocks.map((block) => ({
      ...block,
      elements: block.elements.map((element) => withoutCodes(element, dropped)),
    }));
  }

  /**
   * Notes the file codes a refused code is down to and returns the keys `withoutCodes` drops them by
   * (an element id for its question code). A question code: its own when the file gave it, else the
   * file's code it clashes with — the other question's code, else the file's answer codes that name
   * either question's export columns. An answer code: its own when the file gave it.
   */
  private refuseFileCodes(
    element: TSurveyImportDraftElement,
    other: TSurveyImportDraftElement | undefined,
    problem: TCodeIssue,
    rest: (string | number)[]
  ): string[] {
    const cause = problem.kind === "invalid_format" ? "invalid" : "taken";
    if (rest.length === 1) {
      if (this.refuseQuestionCode(element, cause)) return [element.id];
      if (other && this.refuseQuestionCode(other, cause)) return [other.id];
      return [element, ...(other ? [other] : [])].flatMap((owner) => this.refuseAnswerCodes(owner));
    }
    const [key, optionIndex] = rest;
    if (rest.length !== 3 || (key !== "choices" && key !== "columns")) return [];
    const option = optionList(element, key)?.[Number(optionIndex)];
    return option ? this.refuseAnswerCode(element, key, option.id) : [];
  }

  private refuseQuestionCode(element: TSurveyImportDraftElement, cause: TLabelCause): boolean {
    if (!this.fileQuestionCodes.delete(element.id)) return false;
    this.note(element.id).labelCause = cause;
    return true;
  }

  private refuseAnswerCode(
    element: TSurveyImportDraftElement,
    key: TAnswerCodeList,
    optionId: string
  ): string[] {
    const fileKey = answerKey(element.id, key, optionId);
    const value = this.fileAnswerCodes.get(fileKey);
    if (value === undefined) return [];
    this.fileAnswerCodes.delete(fileKey);
    this.note(element.id).values.push({ key, optionId, value });
    return [fileKey];
  }

  /** Every answer code the file gave the element, refused. */
  private refuseAnswerCodes(element: TSurveyImportDraftElement): string[] {
    return ANSWER_CODE_LISTS.flatMap((key) =>
      (optionList(element, key) ?? []).flatMap((option) => this.refuseAnswerCode(element, key, option.id))
    );
  }

  /**
   * The blocks with no code at all, for `fillMissingCodes` to give every one its default, as imports
   * did before ADR 0106. Each code the file gave is noted.
   */
  private withoutFileCodes(blocks: TBlock[]): TBlock[] {
    for (const element of blocks.flatMap((block) => block.elements)) {
      this.refuseQuestionCode(element, "reset");
      this.refuseAnswerCodes(element);
    }
    return blocks.map((block) => ({ ...block, elements: block.elements.map(withoutAnyCode) }));
  }

  /** The report line of a question whose label or option codes were not kept, naming the codes they got. */
  private issueFor(element: TSurveyImportDraftElement): TSurveyImportPipelineIssue[] {
    const notKept = this.notKept.get(element.id);
    const source = this.sources.get(element.id);
    if (!notKept || !source) return [];
    const params: Record<string, string> = {};
    if (notKept.labelCause && source.label !== null && element.code !== undefined) {
      params.label = source.label;
      params.code = element.code;
      params.cause = notKept.labelCause;
    }
    if (notKept.values.length > 0) {
      const codeOf = ({ key, optionId }: TNotKept["values"][number]) =>
        optionList(element, key)?.find((option) => option.id === optionId)?.code ?? "";
      params.values = notKept.values.map(({ value }) => value).join(", ");
      params.codes = notKept.values.map(codeOf).join(", ");
    }
    if (Object.keys(params).length === 0) return [];
    return [
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: source.questionTag,
        questionRef: source.questionRef,
        params,
      },
    ];
  }
}

/**
 * Two or more labels that are no valid code, most often a questionnaire numbered 01, 02, …, read as one
 * line (`params.count`, and the first one's `label` and `code`) instead of one per question. A label
 * that was taken, and option codes, keep their own lines: they are rare and worth a look each.
 */
const foldInvalidLabels = (issues: TSurveyImportPipelineIssue[]): TSurveyImportPipelineIssue[] => {
  const invalid = issues.filter((issue) => issue.params?.cause === "invalid");
  if (invalid.length < 2) return issues;
  const rest = issues.flatMap((issue) => {
    if (issue.params?.cause !== "invalid") return [issue];
    const { label: _label, code: _code, cause: _cause, ...params } = issue.params;
    return Object.keys(params).length > 0 ? [{ ...issue, params }] : [];
  });
  const first = invalid[0].params ?? {};
  const summary: TSurveyImportPipelineIssue = {
    code: "code_not_kept",
    severity: "warning",
    params: { cause: "invalid", count: invalid.length, label: first.label ?? "", code: first.code ?? "" },
  };
  return [summary, ...rest];
};

/** `element` without its question code, and without the field codes a form derives from it. */
const withoutQuestionCode = (element: TSurveyImportDraftElement): TSurveyImportDraftElement => {
  const { code: _code, ...rest } = element;
  if (rest.type !== "formFields") return rest;
  return { ...rest, fields: rest.fields.map(({ code: _fieldCode, ...field }) => field) };
};

/** `element` with no question code, no field code and no answer code on any of its option lists. */
const withoutAnyCode = (element: TSurveyImportDraftElement): TSurveyImportDraftElement => {
  let result = withoutQuestionCode(element);
  for (const key of ["choices", "rows", "columns"] as const) {
    const options = (element as Partial<Record<typeof key, TDraftChoice[]>>)[key];
    if (!Array.isArray(options)) continue;
    result = { ...result, [key]: options.map(({ code: _optionCode, ...option }) => option) };
  }
  return result;
};

/** `element` without the codes `dropped` names: its question code by its id, an option's by `answerKey`. */
const withoutCodes = (
  element: TSurveyImportDraftElement,
  dropped: ReadonlySet<string>
): TSurveyImportDraftElement => {
  let result = dropped.has(element.id) ? withoutQuestionCode(element) : element;
  for (const key of ANSWER_CODE_LISTS) {
    const options = optionList(element, key);
    if (!options?.some((option) => dropped.has(answerKey(element.id, key, option.id)))) continue;
    const kept = options.map((option) => {
      if (!dropped.has(answerKey(element.id, key, option.id))) return option;
      const { code: _code, ...rest } = option;
      return rest;
    });
    result = { ...result, [key]: kept };
  }
  return result;
};

/**
 * The blocks with every question and answer code set: the file's where it can keep them, the default
 * elsewhere, then checked by `validateSurveyCodes` and refilled where it refuses one of the file's.
 * `sources` is keyed by element id; `embeddedDataNames` are the names a code must not take (the
 * draft's hidden fields).
 */
export function applyImportCodes<TBlock extends { elements: TSurveyImportDraftElement[] }>(
  blocks: readonly TBlock[],
  options: { embeddedDataNames: readonly string[]; sources: ReadonlyMap<string, TImportCodeSource> }
): { blocks: TBlock[]; issues: TSurveyImportPipelineIssue[] } {
  return new ImportCodeAssigner<TBlock>(options.embeddedDataNames, options.sources).run(blocks);
}
