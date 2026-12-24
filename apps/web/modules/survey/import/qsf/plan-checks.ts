import { MAX_FORM_FIELDS } from "@formbricks/types/surveys/form-fields";
import {
  IMPORT_PLAN_RANGES,
  addPlanFailure,
  cleanRuleNotes,
  collectPlanEntries,
  collectPlanSkips,
  isImportPlanRange,
  judgePlanRef,
} from "../core/plan-checks";
import { SURVEY_IMPORT_PLAN_MAX_RANKING_OPTIONS } from "../limits";
import {
  QSF_PLAN_ADDRESS_FIELDS,
  QSF_PLAN_CONTACT_FIELDS,
  QSF_PLAN_ELEMENT_TYPES,
  QSF_PLAN_INPUT_TYPES,
  type TQsfPlanElementType,
  type TQsfPlanFormField,
  type TQsfPlanQuestion,
  ZQsfImportPlanEnvelope,
  ZQsfPlanPage,
  ZQsfPlanQuestion,
  ZQsfPlanSkip,
} from "./plan-schema";
import type { TQsfQuestion, TQsfSlider, TQsfSurvey, TQsfTextKey } from "./qsf-model";

/**
 * The code checks on an AI plan (ENG-3479). The plan is untrusted output — the file it was made from
 * can say anything to the model — so nothing in it is used until it passes here:
 *
 * - each question exactly once: one entry, or skipped; refs outside the call are ignored;
 * - each text key owned by that question and used once;
 * - the type on the allowlist, and the roles fitting the type (counts included);
 * - free text (notes, skip reasons) cleaned and capped, for the report only.
 *
 * A question that fails gets the reasons back for one retry (`ai-plan.ts`).
 */

const ALLOWED_TYPES: ReadonlySet<string> = new Set(QSF_PLAN_ELEMENT_TYPES);

export type TQsfPlanFailure =
  /** Never asked: the import's AI budget (calls, prompt size or time) ran out first. */
  | "ai_budget"
  /** Asked, but its call ran out of its own time, split into halves too. */
  | "ai_timeout"
  | "invalid_output"
  | "invalid_entry"
  | "missing"
  | "duplicate_ref"
  | "placed_and_skipped"
  | "type_not_allowed"
  /** A contact form, an address or a Form fields question planned for a question that is no form. */
  | "not_a_form"
  | "foreign_key"
  | "key_reused"
  | "role_not_for_type"
  | "missing_role"
  | "too_few_options"
  | "too_many_options"
  | "invalid_range"
  | "missing_format";

type TQsfPlanInputType = NonNullable<TQsfPlanQuestion["inputType"]>;

export interface TQsfPlannedOption {
  key: TQsfTextKey;
  special?: "other" | "none";
}

export interface TQsfPlannedQuestion {
  ref: string;
  type: TQsfPlanElementType;
  required: boolean;
  choices: TQsfPlannedOption[];
  rows: TQsfTextKey[];
  columns: TQsfTextKey[];
  labelKey: TQsfTextKey | null;
  contactFields: { field: TQsfPlanFormField; key: TQsfTextKey }[];
  /** A Form fields question's fields, in the file's order. */
  formFields: { key: TQsfTextKey; inputType: TQsfPlanInputType }[];
  inputType: TQsfPlanInputType;
  scale: TQsfPlanQuestion["scale"];
  range: number | null;
  format: TQsfPlanQuestion["format"];
  notes: string[];
  /** Options the AI left out of a list the element shows, for the report. */
  leftOut: TQsfTextKey[];
}

export interface TQsfCheckedPlan {
  questions: Map<string, TQsfPlannedQuestion>;
  /** Notes on each page's branch and randomizer rules, by page id. */
  pageNotes: Map<string, string[]>;
  /** Skipped by the AI, with its cleaned reason (or `null`). */
  skipped: Map<string, string | null>;
  failures: Map<string, TQsfPlanFailure[]>;
}

/** One answered AI call: the refs it was asked about and what came back. */
export interface TQsfPlanResponse {
  refs: ReadonlySet<string>;
  object: unknown;
}

const sourceKeys = (question: TQsfQuestion, source: "choices" | "answers" | null): TQsfTextKey[] =>
  source === null ? [] : question[source].map((option) => option.key);

type TRoleResult = { ok: true; question: TQsfPlannedQuestion } | { ok: false; reasons: TQsfPlanFailure[] };

type TFail = (reason: TQsfPlanFailure) => void;
type TOptionRole = "choicesFrom" | "rowsFrom" | "columnsFrom";

/** The types each role belongs to. A role set on any other type says the model misread the question. */
const ROLE_TYPES: Record<
  TOptionRole | "otherChoiceKey" | "noneChoiceKey" | "labelKey" | "contactFields",
  readonly TQsfPlanElementType[]
> = {
  choicesFrom: ["multipleChoiceSingle", "multipleChoiceMulti", "ranking"],
  rowsFrom: ["matrix"],
  columnsFrom: ["matrix"],
  otherChoiceKey: ["multipleChoiceSingle", "multipleChoiceMulti"],
  noneChoiceKey: ["multipleChoiceMulti"],
  labelKey: ["consent"],
  contactFields: ["contactInfo", "address", "formFields"],
};

const usesRole = (type: TQsfPlanElementType, role: keyof typeof ROLE_TYPES): boolean =>
  ROLE_TYPES[role].includes(type);

/** Every key a role names is one of this question's own, and each is used once. */
function checkRoleKeys(question: TQsfQuestion, entry: TQsfPlanQuestion, fail: TFail): void {
  const ownKeys = new Set([...sourceKeys(question, "choices"), ...sourceKeys(question, "answers")]);
  const used = new Set<string>();
  const roleKeys = [
    entry.otherChoiceKey,
    entry.noneChoiceKey,
    entry.labelKey,
    ...entry.excludedKeys,
    ...entry.contactFields.map((field) => field.key),
  ].filter((key): key is string => key !== null);
  for (const key of roleKeys) {
    if (!ownKeys.has(key)) fail("foreign_key");
    else if (used.has(key)) fail("key_reused");
    used.add(key);
  }
}

/** Roles the type does not use are empty. */
function checkUnusedRoles(type: TQsfPlanElementType, entry: TQsfPlanQuestion, fail: TFail): void {
  for (const role of Object.keys(ROLE_TYPES) as (keyof typeof ROLE_TYPES)[]) {
    const isSet = role === "contactFields" ? entry.contactFields.length > 0 : entry[role] !== null;
    if (isSet && !usesRole(type, role)) fail("role_not_for_type");
  }
}

/** A multiple choice or ranking question's options, with its other and none choices marked. */
function planChoices(
  type: TQsfPlanElementType,
  entry: TQsfPlanQuestion,
  listed: (source: "choices" | "answers") => TQsfTextKey[],
  fail: TFail
): TQsfPlannedOption[] {
  if (entry.choicesFrom === null) {
    fail("missing_role");
    return [];
  }
  const special = new Map<string, "other" | "none">();
  if (entry.otherChoiceKey) special.set(entry.otherChoiceKey, "other");
  if (entry.noneChoiceKey) special.set(entry.noneChoiceKey, "none");
  const keys = listed(entry.choicesFrom);
  for (const key of special.keys()) if (!keys.includes(key)) fail("foreign_key");
  const choices = keys.map((key): TQsfPlannedOption => {
    const role = special.get(key);
    return role ? { key, special: role } : { key };
  });
  if (choices.length < 2) fail("too_few_options");
  if (type === "ranking" && choices.length > SURVEY_IMPORT_PLAN_MAX_RANKING_OPTIONS) fail("too_many_options");
  return choices;
}

const otherSource = (source: "choices" | "answers"): "choices" | "answers" =>
  source === "choices" ? "answers" : "choices";

/**
 * A matrix's rows and columns, from two different lists. A matrix has only two, so one the AI named
 * settles the other: Gemini named the rows and left the scale out of a plain Likert matrix, twice.
 */
function planMatrix(
  entry: TQsfPlanQuestion,
  listed: (source: "choices" | "answers") => TQsfTextKey[],
  fail: TFail
): { rows: TQsfTextKey[]; columns: TQsfTextKey[] } {
  const rowsFrom = entry.rowsFrom ?? (entry.columnsFrom === null ? null : otherSource(entry.columnsFrom));
  const columnsFrom = entry.columnsFrom ?? (rowsFrom === null ? null : otherSource(rowsFrom));
  if (rowsFrom === null || columnsFrom === null || rowsFrom === columnsFrom) {
    fail("missing_role");
    return { rows: [], columns: [] };
  }
  const rows = listed(rowsFrom);
  const columns = listed(columnsFrom);
  if (rows.length < 1 || columns.length < 2) fail("too_few_options");
  return { rows, columns };
}

/**
 * The points a Qualtrics slider offers: its stars, or every whole number from its min to its max.
 * `null` when the file does not say.
 */
export function sliderPoints(slider: TQsfSlider | null): number | null {
  if (!slider) return null;
  if (slider.stars !== null) return slider.stars >= 1 ? Math.floor(slider.stars) : null;
  if (slider.min === null || slider.max === null || slider.max < slider.min) return null;
  return Math.floor(slider.max) - Math.ceil(slider.min) + 1;
}

/** The smallest rating size that holds every point, or the largest a rating has. */
export const ratingRangeFor = (points: number): number =>
  IMPORT_PLAN_RANGES.rating.find((range) => range >= points) ?? Math.max(...IMPORT_PLAN_RANGES.rating);

/**
 * A rating, CSAT or CES question's range, one its type allows, and its scale. A slider's own size
 * decides a rating's: asked, the model counted the same slider differently from one call to the next.
 */
function planRange(
  type: "rating" | "csat" | "ces",
  entry: TQsfPlanQuestion,
  fail: TFail,
  { sliderSize, choiceCount }: { sliderSize: number | null; choiceCount: number }
): number | null {
  // No scale is a number scale, as the assembly builds it: the file says nothing else.
  if (type === "rating" && sliderSize !== null) return ratingRangeFor(sliderSize);
  // A range left out is a CSAT's only one, or the question's own number of choices when that is one the
  // type takes: on a retry asked only for the scale, Gemini dropped the range it had given.
  const leftOut = type === "csat" ? 5 : choiceCount;
  const range = entry.range === null ? leftOut : Number(entry.range);
  if (!isImportPlanRange(type, range)) fail("invalid_range");
  return range;
}

/** The roles that name choices of their own: a consent's label, a contact form's fields. */
function checkChoiceRoles(
  type: TQsfPlanElementType,
  question: TQsfQuestion,
  entry: TQsfPlanQuestion,
  fail: TFail
): void {
  const choiceKeys = new Set(sourceKeys(question, "choices"));
  if (type === "consent" && (entry.labelKey === null || !choiceKeys.has(entry.labelKey))) {
    fail("missing_role");
  }
  if (entry.contactFields.some((field) => !choiceKeys.has(field.key))) fail("foreign_key");
}

/**
 * Whether every field of the form is one of the type's own, each once: only then does a contact form or
 * an address hold the whole question. Any other form is a Form fields element, whatever the model called
 * it, so no field of the file is dropped for having no place in the fixed ones.
 */
function fitsFixedForm(
  type: "contactInfo" | "address",
  question: TQsfQuestion,
  entry: TQsfPlanQuestion
): boolean {
  const own: ReadonlySet<string> = new Set(
    type === "address" ? QSF_PLAN_ADDRESS_FIELDS : QSF_PLAN_CONTACT_FIELDS
  );
  const fields = entry.contactFields.map(({ field }) => field);
  return (
    fields.length > 0 &&
    fields.length === question.choices.length &&
    new Set(fields).size === fields.length &&
    fields.every((field) => own.has(field))
  );
}

const isInputType = (field: string): field is TQsfPlanInputType =>
  (QSF_PLAN_INPUT_TYPES as readonly string[]).includes(field);

/** A Form fields question's fields: every choice in the file's order, as text unless the plan says more. */
function planFormFields(
  entry: TQsfPlanQuestion,
  keys: readonly TQsfTextKey[],
  fail: TFail
): TQsfPlannedQuestion["formFields"] {
  if (keys.length === 0) fail("too_few_options");
  const fieldByKey = new Map(entry.contactFields.map(({ key, field }) => [key, field]));
  return keys.slice(0, MAX_FORM_FIELDS).map((key) => {
    const field = fieldByKey.get(key) ?? "text";
    return { key, inputType: isInputType(field) ? field : "text" };
  });
}

/**
 * The keys the AI left out of a list the element shows. A list the element does not show at all, such
 * as an NPS question's 0–10 choices, is not a loss worth a report line.
 */
function leftOutKeys(
  type: TQsfPlanElementType,
  question: TQsfQuestion,
  entry: TQsfPlanQuestion
): TQsfTextKey[] {
  const excluded = new Set(entry.excludedKeys);
  const shown = (["choicesFrom", "rowsFrom", "columnsFrom"] as const)
    .filter((role) => usesRole(type, role))
    .map((role) => entry[role]);
  return [...new Set(shown)].flatMap((source) =>
    sourceKeys(question, source).filter((key) => excluded.has(key))
  );
}

const isRatingType = (type: TQsfPlanElementType): type is "rating" | "csat" | "ces" =>
  type === "rating" || type === "csat" || type === "ces";

/**
 * The type to build: a contact form or an address that does not hold the whole form becomes a Form fields
 * question, and none of the three is taken for a question that is no form (`null`).
 */
function resolveType(
  planned: TQsfPlanElementType,
  question: TQsfQuestion,
  entry: TQsfPlanQuestion
): TQsfPlanElementType | null {
  if (!usesRole(planned, "contactFields")) return planned;
  if (!question.formChoiceKeys) return null;
  const isFixedForm = planned === "contactInfo" || planned === "address";
  return isFixedForm && !fitsFixedForm(planned, question, entry) ? "formFields" : planned;
}

/** Whether the roles in one entry fit its type and the question it is about. */
export function checkQuestionRoles(question: TQsfQuestion, entry: TQsfPlanQuestion): TRoleResult {
  if (!ALLOWED_TYPES.has(entry.type)) {
    return { ok: false, reasons: ["type_not_allowed"] };
  }
  const type = resolveType(entry.type as TQsfPlanElementType, question, entry);
  if (type === null) return { ok: false, reasons: ["not_a_form"] };
  const reasons = new Set<TQsfPlanFailure>();
  const fail: TFail = (reason) => reasons.add(reason);

  checkRoleKeys(question, entry, fail);
  if (reasons.size > 0) return { ok: false, reasons: [...reasons] };

  const excluded = new Set(entry.excludedKeys);
  const listed = (source: "choices" | "answers") =>
    sourceKeys(question, source).filter((key) => !excluded.has(key));

  checkUnusedRoles(type, entry, fail);
  const choices = usesRole(type, "choicesFrom") ? planChoices(type, entry, listed, fail) : [];
  const { rows, columns } = usesRole(type, "rowsFrom")
    ? planMatrix(entry, listed, fail)
    : { rows: [], columns: [] };
  const range = isRatingType(type)
    ? planRange(type, entry, fail, {
        sliderSize: sliderPoints(question.slider),
        choiceCount: sourceKeys(question, "choices").length,
      })
    : null;
  if (type === "date" && entry.format === null) fail("missing_format");
  const formKeys = type === "formFields" ? listed("choices") : [];
  const formFields = type === "formFields" ? planFormFields(entry, formKeys, fail) : [];
  checkChoiceRoles(type, question, entry, fail);

  if (reasons.size > 0) return { ok: false, reasons: [...reasons] };

  return {
    ok: true,
    question: {
      ref: question.ref,
      type,
      required: entry.required,
      choices,
      rows,
      columns,
      labelKey: entry.labelKey,
      contactFields: type === "formFields" ? [] : entry.contactFields,
      formFields,
      inputType: entry.inputType ?? "text",
      scale: entry.scale,
      range,
      format: entry.format,
      notes: cleanRuleNotes(entry.logicNotes),
      leftOut:
        type === "formFields"
          ? [
              ...sourceKeys(question, "choices").filter((key) => excluded.has(key)),
              ...formKeys.slice(MAX_FORM_FIELDS),
            ]
          : leftOutKeys(type, question, entry),
    },
  };
}

type TAddFailure = (ref: string, reason: TQsfPlanFailure) => void;
type TPlanEnvelope = ReturnType<typeof ZQsfImportPlanEnvelope.parse>;

/** Notes for the pages a call holds questions of. A page split across calls keeps the first. */
function readPageNotes(
  survey: TQsfSurvey,
  envelope: TPlanEnvelope,
  refs: ReadonlySet<string>,
  pageNotes: Map<string, string[]>
): void {
  const pageIds = new Set([...refs].map((ref) => survey.questions.get(ref)?.pageId));
  for (const raw of envelope.pages ?? []) {
    const parsed = ZQsfPlanPage.safeParse(raw);
    if (!parsed.success || !pageIds.has(parsed.data.id) || pageNotes.has(parsed.data.id)) continue;
    pageNotes.set(parsed.data.id, cleanRuleNotes(parsed.data.logicNotes));
  }
}

/** One question's verdict: placed, skipped, or failed with why. */
function judgeQuestion(
  plan: TQsfCheckedPlan,
  question: TQsfQuestion,
  entryList: TQsfPlanQuestion[],
  skipList: string[],
  addFailure: TAddFailure
): void {
  const { ref } = question;
  const verdict = judgePlanRef(entryList, skipList);
  if (verdict.kind === "failed") {
    addFailure(ref, verdict.reason);
  } else if (verdict.kind === "skipped") {
    plan.skipped.set(ref, verdict.reason);
  } else if (verdict.kind === "missing") {
    addFailure(ref, "missing");
  } else {
    const result = checkQuestionRoles(question, verdict.entry);
    if (result.ok) plan.questions.set(ref, result.question);
    else for (const reason of result.reasons) addFailure(ref, reason);
  }
}

/**
 * Check the answers of one round of AI calls. Each response is checked within the refs its call was
 * asked about; a ref outside them is ignored, so one call can never place, skip or claim the keys of a
 * question another call owns.
 */
export function checkPlanResponses(survey: TQsfSurvey, responses: TQsfPlanResponse[]): TQsfCheckedPlan {
  const plan: TQsfCheckedPlan = {
    questions: new Map(),
    pageNotes: new Map(),
    skipped: new Map(),
    failures: new Map(),
  };
  const addFailure: TAddFailure = (ref, reason) => addPlanFailure(plan.failures, ref, reason);

  for (const response of responses) {
    const envelope = ZQsfImportPlanEnvelope.safeParse(response.object);
    if (!envelope.success) {
      for (const ref of response.refs) addFailure(ref, "invalid_output");
      continue;
    }

    const entries = collectPlanEntries(envelope.data.questions, response.refs, ZQsfPlanQuestion, (ref) =>
      addFailure(ref, "invalid_entry")
    );
    const skips = collectPlanSkips(envelope.data.skipped, response.refs, ZQsfPlanSkip);
    readPageNotes(survey, envelope.data, response.refs, plan.pageNotes);

    for (const ref of response.refs) {
      const question = survey.questions.get(ref);
      if (plan.failures.has(ref) || !question) continue;
      judgeQuestion(plan, question, entries.get(ref) ?? [], skips.get(ref) ?? [], addFailure);
    }
  }

  return plan;
}

/**
 * Merge a retry round into the first one. The retry's verdicts replace the first round's failures;
 * page notes the first round already had stay.
 */
export function mergeCheckedPlans(first: TQsfCheckedPlan, retry: TQsfCheckedPlan): TQsfCheckedPlan {
  return {
    questions: new Map([...first.questions, ...retry.questions]),
    skipped: new Map([...first.skipped, ...retry.skipped]),
    pageNotes: new Map([...retry.pageNotes, ...first.pageNotes]),
    failures: new Map(retry.failures),
  };
}
