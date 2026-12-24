import type { TSurveyImportDraft } from "../../core/draft";
import { assembleDocumentDraft } from "../assemble";
import type {
  TDocumentLanguages,
  TDocumentPlannedEntry,
  TDocumentPlannedOption,
  TDocumentText,
} from "../plan-checks";
import type { TDocumentPlanRule } from "../plan-schema";

export const WORKSPACE_ID = "clxx1234567890123456789012";

export const languagesOf = (...codes: string[]): TDocumentLanguages => ({
  defaultLanguage: codes[0],
  codes,
  byPlanCode: new Map(codes.map((code) => [code, code])),
});
const ENGLISH = languagesOf("en-US");
export const BILINGUAL = languagesOf("en-US", "de-DE");

/** A text in English, and in German when given. */
export const text = (english: string, german?: string): TDocumentText =>
  new Map(
    german === undefined
      ? [["en-US", english]]
      : [
          ["en-US", english],
          ["de-DE", german],
        ]
  );

export const option = (
  english: string,
  { code = null, isOther = false, german }: { code?: string | null; isOther?: boolean; german?: string } = {}
): TDocumentPlannedOption => ({ code, isOther, text: text(english, german), field: null });

/** A checked entry as `plan-checks.ts` hands it over: an open question unless `fields` say otherwise. */
export const entry = (ref: string, fields: Partial<TDocumentPlannedEntry> = {}): TDocumentPlannedEntry => ({
  ref,
  kind: "openText",
  label: null,
  section: null,
  required: false,
  headline: text(`Question on ${ref}`),
  subheader: null,
  options: [],
  columns: [],
  lowerLabel: null,
  upperLabel: null,
  dropdown: false,
  inputType: "text",
  scale: "number",
  range: null,
  format: "M-d-y",
  rules: [],
  notes: [],
  cells: new Set(),
  unsplitCell: null,
  ...fields,
});

export const yesNo = (ref: string, label: string, fields: Partial<TDocumentPlannedEntry> = {}) =>
  entry(ref, {
    kind: "multipleChoiceSingle",
    label,
    options: [option("Yes", { code: "1" }), option("No", { code: "2" })],
    ...fields,
  });

export const rule = (
  fields: Partial<TDocumentPlanRule> & Pick<TDocumentPlanRule, "question">
): TDocumentPlanRule => ({
  kind: "skipTo",
  operator: "equals",
  values: [],
  target: null,
  ...fields,
});

export const assemble = (
  entries: TDocumentPlannedEntry[],
  params: Partial<Parameters<typeof assembleDocumentDraft>[0]> = {}
) =>
  assembleDocumentDraft({
    entries,
    languages: ENGLISH,
    name: "Visitor survey",
    workspaceId: WORKSPACE_ID,
    signal: new AbortController().signal,
    ...params,
  });

type TElement = Record<string, unknown> & { id: string; type: string; code?: string };
export type TChoice = { id: string; label: Record<string, string>; code?: string };
export type TCondition = {
  id: string;
  connector?: string;
  conditions?: TCondition[];
  leftOperand?: { value: string };
  operator?: string;
  rightOperand?: { value: unknown };
};

export const elementsOf = (document: TSurveyImportDraft) =>
  document.blocks.flatMap((block) => block.elements) as unknown as TElement[];

/** An element by the label the file gives it, which is its question code lowercased (ADR 0106). */
export const elementByCode = (document: TSurveyImportDraft, label: string): TElement => {
  const found = elementsOf(document).find((element) => element.code === label.toLowerCase());
  if (!found) throw new Error(`No element coded ${label}`);
  return found;
};

/** Each element id's question code: tests name elements by code, since ids are random. */
const codeOfId = (document: TSurveyImportDraft, id: unknown): unknown =>
  elementsOf(document).find((element) => element.id === id)?.code ?? id;

export const blockOf = (document: TSurveyImportDraft, label: string) => {
  const index = document.blocks.findIndex((block) =>
    block.elements.some((element) => element.code === label.toLowerCase())
  );
  return { index, block: document.blocks[index] };
};

export const choiceId = (
  document: TSurveyImportDraft,
  elementId: string,
  label: string
): string | undefined =>
  (elementByCode(document, elementId).choices as TChoice[]).find((choice) => choice.label["en-US"] === label)
    ?.id;

/**
 * A rule's conditions, flattened to `[element code, operator, value]` (a nested group as a list of
 * those).
 */
export const conditionsOf =
  (document: TSurveyImportDraft) =>
  (logic: { conditions: unknown }): unknown[] =>
    ((logic.conditions as TCondition).conditions ?? []).map((condition) =>
      condition.conditions
        ? [
            condition.connector,
            condition.conditions.map((inner) => [inner.operator, inner.rightOperand?.value]),
          ]
        : [
            codeOfId(document, condition.leftOperand?.value),
            condition.operator,
            condition.rightOperand?.value,
          ]
    );

export const issueCodes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

export const logicIssues = (issues: { code: string; questionTag?: string }[]) =>
  issues
    .filter((issue) => issue.code === "logic_imported" || issue.code === "logic_not_imported")
    .map((issue) => [issue.questionTag, issue.code]);
