import { createId } from "@paralleldrive/cuid2";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { MAX_FORM_FIELDS } from "@formbricks/types/surveys/form-fields";
import type { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import type { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { V3_SURVEY_MAX_LANGUAGES } from "@/app/api/v3/surveys/schemas";
import { disambiguateLabels } from "../core/choice-labels";
import { getDefaultEndingTexts } from "../core/default-ending";
import type {
  TDraftChoice,
  TDraftElementBase,
  TDraftToggleInput,
  TSurveyImportAssembly,
  TSurveyImportDraft,
  TSurveyImportDraftBlock,
  TSurveyImportDraftElement,
  TSurveyImportDraftEnding,
  TSurveyImportLocaleText,
} from "../core/draft";
import { createSlicer } from "../core/event-loop";
import { SurveyImportIdRegistry } from "../core/id-registry";
import { type TImportCodeSource, applyImportCodes } from "../core/import-codes";
import { languageSettingsFor } from "../core/language-settings";
import { type TSurveyImportPipelineIssue, joinOptionNames } from "../core/report";
import { type TSanitizedTexts, type TSurveyImportText, sanitizeImportTexts } from "../core/sanitize-text";
import { SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION } from "../limits";
import {
  type TDocumentLanguages,
  type TDocumentPlannedEntry,
  type TDocumentPlannedOption,
  type TDocumentText,
  collapseWhitespace,
} from "./plan-checks";
import {
  DOCUMENT_PLAN_FORM_FIELDS,
  DOCUMENT_PLAN_INPUT_TYPES,
  type TDocumentPlanFormField,
  type TDocumentPlanRule,
} from "./plan-schema";

/**
 * The assembly of a document import (ENG-6852): the checked plan's entries become the draft the dialog
 * creates — the locale-keyed request shape — and their routing becomes logic.
 *
 * Every text is the file's, as the checks read it from its cell; here it is sanitized like any imported
 * text (plain text, so a cell's markup is stripped, not shown). Ids are the import's own and random:
 * element ids from `SurveyImportIdRegistry`, every choice, block and ending id from `createId()`. The ID
 * the file gives a question becomes its question code, and an option's code (`1` in `1 = Yes`) its
 * answer code (ADR 0106); routing still reads the file's own spelling of both.
 *
 * Blocks follow the file's sections: consecutive questions of one section share a block, a question
 * outside any is a block of its own. Routing then splits blocks where logic needs a block to start or
 * end — a question asked only if a condition holds starts one, a question that jumps ends one, a jump's
 * target starts one — and becomes logic:
 *
 * - `skipTo`: a rule on the question's block, jumping to the target's block (or the ending) when the
 *   condition holds;
 * - `showIf`: Formbricks has no conditions on showing a block, so the block before it decides where to
 *   go next: to the first of the following conditional blocks whose condition holds, else past them.
 *
 * Every rule the draft carries is reported for checking (`logic_imported`); one the draft cannot carry
 * — its question is not in the draft, or comes later, or its answers are not the question's — is
 * reported as `logic_not_imported`, with the AI's note on it.
 */

export interface TAssembleDocumentDraftParams {
  entries: readonly TDocumentPlannedEntry[];
  languages: TDocumentLanguages;
  name: string;
  workspaceId: string;
  /** Entries the final gate refused on a first pass, by ref. */
  excludedRefs?: ReadonlySet<string>;
  /** Leave every routing rule out, reported as not imported: the gate refused the logic built. */
  withoutLogic?: boolean;
  signal: AbortSignal;
}

type TDocumentInputType = TDocumentPlannedEntry["inputType"];
const isInputType = (field: string | null): field is TDocumentInputType =>
  field !== null && (DOCUMENT_PLAN_INPUT_TYPES as readonly string[]).includes(field);

/** The text keys of one entry, for sanitizing: `R5.headline`, `R5.o2`, … */
const textKey = (ref: string, slot: string): string => `${ref}.${slot}`;

const optionLimit = (entry: TDocumentPlannedEntry) =>
  entry.kind === "formFields" ? MAX_FORM_FIELDS : SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION;

/** Every text the draft can keep, keyed for `sanitizeImportTexts`. */
function collectTexts(entries: readonly TDocumentPlannedEntry[]): Map<string, TSurveyImportText> {
  const texts = new Map<string, TSurveyImportText>();
  const add = (ref: string, slot: string, text: TDocumentText | null) => {
    if (text) texts.set(textKey(ref, slot), { format: "plain", questionRef: ref, byLanguage: new Map(text) });
  };
  for (const entry of entries) {
    add(entry.ref, "headline", entry.headline);
    add(entry.ref, "subheader", entry.subheader);
    add(entry.ref, "lower", entry.lowerLabel);
    add(entry.ref, "upper", entry.upperLabel);
    entry.options
      .slice(0, optionLimit(entry))
      .forEach((option, index) => add(entry.ref, `o${index}`, option.text));
    entry.columns
      .slice(0, optionLimit(entry))
      .forEach((column, index) => add(entry.ref, `c${index}`, column.text));
  }
  return texts;
}

/** Where routing needs a block boundary, by entry ref. */
interface TBoundaries {
  startsBlock: Set<string>;
  endsBlock: Set<string>;
}

/** A resolved condition on an earlier question, by element id. */
type TCondition = TSingleCondition | TConditionGroup;

interface TResolvedRule {
  entry: TDocumentPlannedEntry;
  index: number;
  kind: TDocumentPlanRule["kind"];
  /** The question the condition reads. */
  sourceRef: string;
  conditions: TCondition[];
  /** `skipTo`: the entry jumped to, or `end`. */
  target: TDocumentPlannedEntry | "end" | null;
}

/** The label a question is routed to by: its ID, any case, whitespace collapsed. */
const routingKey = (label: string): string => collapseWhitespace(label).toLowerCase();

const singleCondition = (
  elementId: string,
  operator: TSingleCondition["operator"],
  value?: string | number | string[]
): TSingleCondition => ({
  id: createId(),
  leftOperand: { type: "element", value: elementId },
  operator,
  ...(value === undefined ? {} : { rightOperand: { type: "static", value } }),
});

/**
 * A group of the conditions, each a copy with ids of its own: a condition can be tested from several
 * blocks (a conditional block's gate is on every block before it in its run), and no two rules may
 * share a condition's id.
 */
const group = (connector: "and" | "or", conditions: readonly TCondition[]): TConditionGroup => ({
  id: createId(),
  connector,
  conditions: conditions.map(withFreshIds),
});

/** A single-select question's condition: equal to one choice, one of several, or not a given one. */
const singleChoiceCondition = (
  elementId: string,
  operator: TDocumentPlanRule["operator"],
  ids: string[]
): TCondition | null => {
  if (operator === "doesNotEqual") {
    return ids.length === 1 ? singleCondition(elementId, "doesNotEqual", ids[0]) : null;
  }
  if (operator !== "equals" && operator !== "isAnyOf") return null;
  return ids.length === 1
    ? singleCondition(elementId, "equals", ids[0])
    : singleCondition(elementId, "equalsOneOf", ids);
};

/** A multi-select question's condition: includes one of the choices, or none of them. */
const multiChoiceCondition = (
  elementId: string,
  operator: TDocumentPlanRule["operator"],
  ids: string[]
): TCondition | null => {
  if (operator === "doesNotEqual") return singleCondition(elementId, "doesNotIncludeOneOf", ids);
  if (operator === "equals" || operator === "isAnyOf")
    return singleCondition(elementId, "includesOneOf", ids);
  return null;
};

function withFreshIds(condition: TCondition): TCondition {
  return "conditions" in condition
    ? group(condition.connector, condition.conditions)
    : { ...condition, id: createId() };
}

class DocumentDraftBuilder {
  private readonly issues: TSurveyImportPipelineIssue[] = [];
  private readonly languageCodes: string[];
  private readonly surveyLanguages: TSurveyLanguage[];
  private readonly ids = new SurveyImportIdRegistry();
  /** The element each question became, and the choice ids each of its options became. */
  private readonly elementIds = new Map<string, string>();
  private readonly choiceIds = new Map<string, string[]>();
  /** What the file says about each element's codes, by element id. */
  private readonly codeSources = new Map<string, TImportCodeSource>();
  /** The codes the file gives each entry's options, by choice id, by entry ref. */
  private readonly answerCodes = new Map<string, Map<string, string>>();
  private readonly elementsByRef = new Map<string, TSurveyImportDraftElement>();
  /** The source questions each logic rule was written for (`TSurveyImportAssembly.ruleOwners`). */
  private readonly ruleOwners = new Map<string, string[]>();
  private readonly missingTranslations = new Map<string, number>();

  constructor(
    private readonly params: TAssembleDocumentDraftParams,
    private readonly texts: TSanitizedTexts
  ) {
    // A language named by the plan only belongs in the draft if a retained text has a translation.
    const { defaultLanguage, codes } = params.languages;
    const used = new Set([defaultLanguage]);
    for (const text of texts.byKey.values()) {
      for (const [code, value] of text) if (value) used.add(code);
    }
    this.languageCodes = codes.filter((code) => used.has(code)).slice(0, V3_SURVEY_MAX_LANGUAGES);
    // Only what `findLanguageCodesForDuplicateLabels` reads: the code, and whether it is the default.
    this.surveyLanguages = this.languageCodes.map((code, index) => ({
      language: {
        id: code,
        code,
        alias: null,
        workspaceId: params.workspaceId,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
      default: index === 0,
      enabled: true,
    }));
  }

  async build(): Promise<TSurveyImportAssembly> {
    const { params } = this;
    const { entries } = params;
    this.issues.push(...this.texts.issues);

    const welcome = entries.find((entry) => entry.kind === "welcome");
    const endingEntries = entries.filter((entry) => entry.kind === "ending");
    const questions = entries.filter((entry) => entry !== welcome && entry.kind !== "ending");

    const slice = createSlicer(params.signal);
    const elements: { entry: TDocumentPlannedEntry; element: TSurveyImportDraftElement }[] = [];
    for (const entry of questions) {
      // Yields by elapsed time, by design: a large list should not hold the event loop.
      await slice(); // NOSONAR(typescript:S9382) -- a deliberate yield every slice
      const element = this.buildElement(entry);
      this.elementsByRef.set(entry.ref, element);
      elements.push({ entry, element });
    }

    const endings = await this.buildEndings(endingEntries);
    const rules = params.withoutLogic ? this.reportAllNotImported(questions) : this.resolveRules(questions);
    // ENG-6782: an imported survey is never coded halfway. The draft has no hidden fields.
    const coded = applyImportCodes(this.buildBlocks(elements, rules, endings[0]?.id ?? null), {
      embeddedDataNames: [],
      sources: this.codeSources,
    });
    this.issues.push(...coded.issues);
    const { blocks } = coded;

    const languages = this.languageCodes.map((code, index) => ({
      code,
      default: index === 0,
      enabled: index === 0 || !this.missingTranslations.has(code),
    }));
    for (const [language, count] of this.missingTranslations) {
      this.issues.push({ code: "translation_missing", severity: "warning", params: { language, count } });
    }

    const document: TSurveyImportDraft = {
      workspaceId: params.workspaceId,
      name: params.name,
      type: "link",
      status: "draft",
      defaultLanguage: this.languageCodes[0],
      languages,
      ...(welcome ? { welcomeCard: this.buildWelcome(welcome) } : {}),
      blocks,
      endings,
      hiddenFields: { enabled: true, fieldIds: [] },
      ...languageSettingsFor(languages.filter((language) => language.enabled).length),
    };

    const refByElement = new Map([...this.elementIds].map(([ref, id]) => [id, ref]));
    return {
      document,
      issues: this.issues,
      elementRefs: blocks.map((block) =>
        block.elements.map((element) => refByElement.get(element.id) ?? element.id)
      ),
      ruleOwners: this.ruleOwners,
    };
  }

  /** A text slot in every language; a language the file has no text in gets an empty one, counted. */
  private localeText(ref: string, slot: string): TSurveyImportLocaleText {
    const sanitized = this.texts.byKey.get(textKey(ref, slot));
    const text: TSurveyImportLocaleText = {};
    this.languageCodes.forEach((code, index) => {
      const value = sanitized?.get(code) ?? "";
      if (index > 0 && value === "") {
        this.missingTranslations.set(code, (this.missingTranslations.get(code) ?? 0) + 1);
      }
      text[code] = value;
    });
    return text;
  }

  private optionalText(
    ref: string,
    slot: string,
    source: TDocumentText | null
  ): TSurveyImportLocaleText | undefined {
    return source && source.size > 0 ? this.localeText(ref, slot) : undefined;
  }

  /** The options the element can keep, the rest reported as left out. */
  private cappedOptions(entry: TDocumentPlannedEntry, options: readonly TDocumentPlannedOption[]) {
    const capped = options.slice(0, optionLimit(entry));
    if (options.length > capped.length) {
      const leftOut = options.slice(capped.length);
      this.issues.push({
        code: "options_left_out",
        severity: "warning",
        questionTag: entry.label ?? entry.ref,
        questionRef: entry.ref,
        params: {
          count: leftOut.length,
          options: joinOptionNames(leftOut.map((option) => option.text.get(this.languageCodes[0]) ?? "…")),
        },
      });
    }
    return capped;
  }

  private buildChoices(
    entry: TDocumentPlannedEntry,
    options: readonly TDocumentPlannedOption[],
    prefix: "o" | "c",
    keepOther: boolean,
    takeCodes = true
  ): TDraftChoice[] {
    const capped = this.cappedOptions(entry, options);
    // Formbricks keeps the "Other" choice last, under its fixed id.
    const otherIndex = keepOther ? capped.findIndex((option) => option.isOther) : -1;
    const order = capped.map((_option, index) => index).filter((index) => index !== otherIndex);
    if (otherIndex >= 0) order.push(otherIndex);

    const choices = order.map((index) => ({
      id: index === otherIndex ? "other" : createId(),
      label: this.localeText(entry.ref, `${prefix}${index}`),
    }));
    // A matrix's rows keep their default codes, as in a Qualtrics import (ADR 0106).
    const answerCodes = takeCodes ? this.answerCodes.get(entry.ref) : undefined;
    order.forEach((index, position) => {
      const code = capped[index].code;
      if (code !== null) answerCodes?.set(choices[position].id, code);
    });
    if (disambiguateLabels(choices, this.languageCodes, this.surveyLanguages)) {
      this.issues.push({
        code: "choice_label_renamed",
        severity: "info",
        questionTag: entry.label ?? entry.ref,
        questionRef: entry.ref,
      });
    }
    if (prefix === "o") {
      // By the option's place in the file, for routing: its code or text names it there.
      const byFileOrder: string[] = [];
      order.forEach((index, position) => {
        byFileOrder[index] = choices[position].id;
      });
      this.choiceIds.set(entry.ref, byFileOrder);
    }
    return choices;
  }

  private buildElement(entry: TDocumentPlannedEntry): TSurveyImportDraftElement {
    const id = this.ids.next();
    this.elementIds.set(entry.ref, id);
    const answerCodes = new Map<string, string>();
    this.answerCodes.set(entry.ref, answerCodes);
    this.codeSources.set(id, {
      questionRef: entry.ref,
      questionTag: entry.label ?? entry.ref,
      label: entry.label,
      answerCodes,
    });
    if (entry.unsplitCell) {
      this.issues.push({
        code: "text_not_split",
        severity: "warning",
        questionTag: entry.label ?? entry.ref,
        questionRef: entry.ref,
        params: { cell: entry.unsplitCell },
      });
    }

    const subheader = this.optionalText(entry.ref, "subheader", entry.subheader);
    const base: TDraftElementBase & { subheader?: TSurveyImportLocaleText } = {
      id,
      headline: this.localeText(entry.ref, "headline"),
      required: entry.required,
      isDraft: true,
      ...(subheader ? { subheader } : {}),
    };

    switch (entry.kind) {
      case "multipleChoiceSingle":
      case "multipleChoiceMulti": {
        const choices = this.buildChoices(entry, entry.options, "o", true);
        return {
          ...base,
          type: entry.kind,
          choices,
          shuffleOption: "none",
          displayType: entry.dropdown ? "dropdown" : "list",
        };
      }
      case "ranking":
        return {
          ...base,
          type: "ranking",
          choices: this.buildChoices(entry, entry.options, "o", false),
          shuffleOption: "none",
        };
      case "matrix":
        return {
          ...base,
          type: "matrix",
          rows: this.buildChoices(entry, entry.options, "o", false, false),
          columns: this.buildChoices(entry, entry.columns, "c", false),
          shuffleOption: "none",
        };
      case "nps":
        return { ...base, type: "nps", isColorCodingEnabled: false, ...this.scaleLabels(entry) };
      case "rating":
      case "csat":
      case "ces":
        return {
          ...base,
          type: entry.kind,
          scale: entry.scale,
          range: entry.range ?? 5,
          isColorCodingEnabled: false,
          ...this.scaleLabels(entry),
        };
      case "date":
        return { ...base, type: "date", format: entry.format };
      case "fileUpload":
        return { ...base, type: "fileUpload", allowMultipleFiles: false };
      case "consent": {
        // The text to agree to is the checkbox's label, not a description above it as well.
        const { subheader: _subheader, ...consent } = base;
        if (!subheader) {
          // Kept rather than dropped, its text standing in as the label, and flagged: no text the
          // file has for the checkbox was found, and consent wording is never made up (ENG-7068).
          this.issues.push({
            code: "consent_label_from_headline",
            severity: "warning",
            questionTag: entry.label ?? entry.ref,
            questionRef: entry.ref,
          });
        }
        return { ...consent, type: "consent", label: subheader ?? base.headline };
      }
      case "address":
        return { ...base, type: "address", ...this.formFields(entry, DOCUMENT_PLAN_FORM_FIELDS.address) };
      case "contactInfo":
        return {
          ...base,
          type: "contactInfo",
          ...this.formFields(entry, DOCUMENT_PLAN_FORM_FIELDS.contactInfo),
        };
      case "formFields":
        return {
          ...base,
          type: "formFields",
          fields: this.cappedOptions(entry, entry.options).map(({ field }, index) => ({
            id: createId(),
            label: this.localeText(entry.ref, `o${index}`),
            required: entry.required,
            inputType: isInputType(field) ? field : "text",
          })),
        };
      case "cta":
      case "welcome":
        return { ...base, type: "cta", buttonExternal: false };
      default:
        return {
          ...base,
          type: "openText",
          inputType: entry.inputType,
          longAnswer: entry.inputType === "text",
          charLimit: { enabled: false },
        };
    }
  }

  /**
   * An address or contact form's fields: each the file lists is shown, labelled with the file's text and
   * required as the question is; any other is hidden, with no label.
   */
  private formFields<TField extends TDocumentPlanFormField>(
    entry: TDocumentPlannedEntry,
    fields: readonly TField[]
  ): Record<TField, TDraftToggleInput> {
    const listedAt = new Map(entry.options.map((option, index) => [option.field, index]));
    const hidden = Object.fromEntries(this.languageCodes.map((code) => [code, ""]));
    return Object.fromEntries(
      fields.map((field) => {
        const index = listedAt.get(field);
        return [
          field,
          index === undefined
            ? { show: false, required: false, placeholder: { ...hidden } }
            : { show: true, required: entry.required, placeholder: this.localeText(entry.ref, `o${index}`) },
        ];
      })
    ) as Record<TField, TDraftToggleInput>;
  }

  private scaleLabels(entry: TDocumentPlannedEntry) {
    const lowerLabel = this.optionalText(entry.ref, "lower", entry.lowerLabel);
    const upperLabel = this.optionalText(entry.ref, "upper", entry.upperLabel);
    return { ...(lowerLabel ? { lowerLabel } : {}), ...(upperLabel ? { upperLabel } : {}) };
  }

  private buildWelcome(entry: TDocumentPlannedEntry): NonNullable<TSurveyImportDraft["welcomeCard"]> {
    const subheader = this.optionalText(entry.ref, "subheader", entry.subheader);
    return {
      enabled: true,
      headline: this.localeText(entry.ref, "headline"),
      ...(subheader ? { subheader } : {}),
    };
  }

  /** The file's closing texts, or the editor's default ending, reported, when it has none. */
  private async buildEndings(entries: readonly TDocumentPlannedEntry[]): Promise<TSurveyImportDraftEnding[]> {
    if (entries.length > 0) {
      return entries.map((entry) => {
        const subheader = this.optionalText(entry.ref, "subheader", entry.subheader);
        return {
          id: createId(),
          type: "endScreen",
          headline: this.localeText(entry.ref, "headline"),
          ...(subheader ? { subheader } : {}),
        };
      });
    }

    const defaults = await getDefaultEndingTexts(this.languageCodes);
    this.issues.push({ code: "ending_added", severity: "info", params: { subject: "ending" } });
    const text = (part: "headline" | "subheader"): TSurveyImportLocaleText =>
      Object.fromEntries(this.languageCodes.map((code, index) => [code, defaults[index]?.[part] ?? ""]));
    return [{ id: createId(), type: "endScreen", headline: text("headline"), subheader: text("subheader") }];
  }

  private reportRule(entry: TDocumentPlannedEntry, index: number, imported: boolean): void {
    const description = entry.notes[index];
    this.issues.push({
      code: imported ? "logic_imported" : "logic_not_imported",
      // Imported or not, the user checks it: the report opens itself on a warning.
      severity: "warning",
      questionTag: entry.label ?? entry.ref,
      questionRef: entry.ref,
      ...(description ? { params: { description } } : {}),
    });
  }

  private reportAllNotImported(questions: readonly TDocumentPlannedEntry[]): TResolvedRule[] {
    for (const entry of questions)
      entry.rules.forEach((_rule, index) => this.reportRule(entry, index, false));
    return [];
  }

  /**
   * A question of the draft named by a rule: by its line, or by the ID the file gives it when only one
   * question has that ID. An ID two questions share names neither: the rule is reported as not imported
   * rather than routed to whichever came first.
   */
  private findQuestion(
    questions: readonly TDocumentPlannedEntry[],
    name: string
  ): TDocumentPlannedEntry | undefined {
    const key = routingKey(name);
    const byLine = questions.find(
      (entry) => entry.ref.toLowerCase() === key && this.elementIds.has(entry.ref)
    );
    if (byLine) return byLine;
    const byLabel = questions.filter(
      (entry) => entry.label !== null && routingKey(entry.label) === key && this.elementIds.has(entry.ref)
    );
    return byLabel.length === 1 ? byLabel[0] : undefined;
  }

  /** The choice ids a rule's values name on the question it reads, or `null` when one names none. */
  private choicesNamed(question: TDocumentPlannedEntry, values: readonly string[]): string[] | null {
    const ids = this.choiceIds.get(question.ref) ?? [];
    const found: string[] = [];
    for (const value of values) {
      const key = routingKey(value);
      const index = question.options.findIndex(
        (option) =>
          (option.code !== null && routingKey(option.code) === key) ||
          routingKey(option.text.get(this.languageCodes[0]) ?? "") === key
      );
      const id = ids[index];
      if (index < 0 || id === undefined) return null;
      if (!found.includes(id)) found.push(id);
    }
    return found.length > 0 ? found : null;
  }

  /** The condition a rule tests, in the operator Formbricks logic has for its question's type. */
  private buildCondition(question: TDocumentPlannedEntry, rule: TDocumentPlanRule): TCondition | null {
    const elementId = this.elementIds.get(question.ref);
    if (!elementId) return null;
    const { operator, values } = rule;

    if (operator === "isSubmitted" || operator === "isSkipped") {
      if (operator === "isSkipped" && question.required) return null;
      const answerable = !["cta", "consent"].includes(question.kind);
      return answerable ? singleCondition(elementId, operator) : null;
    }

    switch (question.kind) {
      case "multipleChoiceSingle": {
        const ids = this.choicesNamed(question, values);
        return ids ? singleChoiceCondition(elementId, operator, ids) : null;
      }
      case "multipleChoiceMulti": {
        const ids = this.choicesNamed(question, values);
        return ids ? multiChoiceCondition(elementId, operator, ids) : null;
      }
      case "nps":
      case "rating":
      case "csat":
      case "ces":
        return this.numericCondition(elementId, operator, values);
      case "openText":
        return question.inputType === "number" ? this.numericCondition(elementId, operator, values) : null;
      default:
        return null;
    }
  }

  private numericCondition(
    elementId: string,
    operator: TDocumentPlanRule["operator"],
    values: readonly string[]
  ): TCondition | null {
    // An empty value is no number: `Number("")` is 0, which would turn the rule into "equals 0".
    const texts = values.map((value) => collapseWhitespace(value));
    if (texts.length === 0 || texts.includes("")) return null;
    const numbers = texts.map(Number);
    if (numbers.some((value) => !Number.isFinite(value))) return null;
    if (operator === "isAnyOf") {
      return numbers.length === 1
        ? singleCondition(elementId, "equals", numbers[0])
        : group(
            "or",
            numbers.map((value) => singleCondition(elementId, "equals", value))
          );
    }
    if (numbers.length !== 1) return null;
    return singleCondition(elementId, operator, numbers[0]);
  }

  /** Every routing rule of the questions, resolved against the draft, or reported as not imported. */
  private resolveRules(questions: readonly TDocumentPlannedEntry[]): TResolvedRule[] {
    const position = new Map(questions.map((entry, index) => [entry.ref, index]));
    const resolved: TResolvedRule[] = [];

    questions.forEach((entry, at) => {
      entry.rules.forEach((rule, index) => {
        const source = this.findQuestion(questions, rule.question);
        const sourceAt = source ? position.get(source.ref) : undefined;
        // A condition reads an answer already given: a question before this one, or itself for a jump.
        const readsEarlier =
          sourceAt !== undefined && (rule.kind === "skipTo" ? sourceAt <= at : sourceAt < at);
        const condition = source && readsEarlier ? this.buildCondition(source, rule) : null;

        const target = rule.kind === "skipTo" ? this.jumpTarget(questions, position, rule, at) : null;

        const usable = condition !== null && (rule.kind === "showIf" || target !== null);
        if (usable && source) {
          resolved.push({
            entry,
            index,
            kind: rule.kind,
            sourceRef: source.ref,
            conditions: [condition],
            target,
          });
        } else {
          this.reportRule(entry, index, false);
        }
      });
    });
    return resolved;
  }

  /**
   * Where a jump from the question at `at` lands: the ending, or a question after it. `null` when the
   * rule names no target, or one that is not a later question.
   */
  private jumpTarget(
    questions: readonly TDocumentPlannedEntry[],
    position: ReadonlyMap<string, number>,
    rule: TDocumentPlanRule,
    at: number
  ): TResolvedRule["target"] {
    const named = rule.target ?? undefined;
    if (named === undefined) return null;
    if (routingKey(named) === "end") return "end";
    const found = this.findQuestion(questions, named);
    const foundAt = found ? position.get(found.ref) : undefined;
    return found && foundAt !== undefined && foundAt > at ? found : null;
  }

  /** Where routing needs blocks to start or end. */
  private boundaries(rules: readonly TResolvedRule[]): TBoundaries {
    const startsBlock = new Set<string>();
    const endsBlock = new Set<string>();
    for (const rule of rules) {
      // A conditional question is a block of its own: a question after it that is asked of everyone
      // must not be skipped with it.
      if (rule.kind === "showIf") {
        startsBlock.add(rule.entry.ref);
        endsBlock.add(rule.entry.ref);
      } else {
        endsBlock.add(rule.entry.ref);
        if (rule.target !== "end" && rule.target !== null) startsBlock.add(rule.target.ref);
      }
    }
    return { startsBlock, endsBlock };
  }

  private buildBlocks(
    elements: readonly { entry: TDocumentPlannedEntry; element: TSurveyImportDraftElement }[],
    rules: readonly TResolvedRule[],
    endingId: string | null
  ): TSurveyImportDraftBlock[] {
    const blocks = groupIntoBlocks(elements, this.boundaries(rules));

    const blockOf = new Map<string, number>();
    blocks.forEach((block, index) => block.refs.forEach((ref) => blockOf.set(ref, index)));
    const logic = blocks.map((): TSurveyBlockLogic[] => []);
    const fallback: (string | undefined)[] = blocks.map(() => undefined);

    this.buildJumps(blocks, blockOf, rules, logic, endingId);
    this.buildGates(blocks, blockOf, rules, logic, fallback, endingId);
    numberRepeatedNames(blocks);

    return blocks.map(({ refs: _refs, section: _section, ...block }, index) => ({
      ...block,
      ...(logic[index].length > 0 ? { logic: logic[index] } : {}),
      ...(logic[index].length > 0 && fallback[index] ? { logicFallback: fallback[index] } : {}),
    }));
  }

  /** `skipTo` rules as jumps from the block their question is in, each reported as imported or not. */
  private buildJumps(
    blocks: readonly TSurveyImportDraftBlock[],
    blockOf: ReadonlyMap<string, number>,
    rules: readonly TResolvedRule[],
    logic: TSurveyBlockLogic[][],
    endingId: string | null
  ): void {
    for (const rule of rules) {
      if (rule.kind !== "skipTo") continue;
      const at = blockOf.get(rule.entry.ref);
      const target =
        rule.target === "end" ? endingId : rule.target && blocks[blockOf.get(rule.target.ref) ?? -1]?.id;
      if (at === undefined || !target) {
        this.reportRule(rule.entry, rule.index, false);
        continue;
      }
      const id = createId();
      logic[at].push({
        id,
        conditions: group("and", rule.conditions),
        actions: [{ id: createId(), objective: "jumpToBlock", target }],
      });
      this.ruleOwners.set(id, [rule.entry.ref]);
      this.reportRule(rule.entry, rule.index, true);
    }
  }

  /**
   * `showIf` rules as jumps. A conditional block is reached through the block before the run of
   * conditional blocks it is in: that block jumps to the first of them whose condition holds, else past
   * the run, and each of them on to the next whose condition holds, else past the run. A condition must
   * read a block before the run, which is where it is tested.
   */
  private buildGates(
    blocks: readonly TSurveyImportDraftBlock[],
    blockOf: ReadonlyMap<string, number>,
    rules: readonly TResolvedRule[],
    logic: TSurveyBlockLogic[][],
    fallback: (string | undefined)[],
    endingId: string | null
  ): void {
    const showIf = rules.filter((rule) => rule.kind === "showIf");
    const gated = new Set(showIf.map((rule) => blockOf.get(rule.entry.ref)));
    /** The first block of the run of conditional blocks a block is in. */
    const runStart = (at: number): number => {
      let start = at;
      while (start > 0 && gated.has(start - 1)) start -= 1;
      return start;
    };

    const gates = new Map<number, { conditions: TCondition[]; rules: TResolvedRule[] }>();
    for (const rule of showIf) {
      const at = blockOf.get(rule.entry.ref);
      // The condition must read a block before the run, which is where it is tested.
      const sourceAt = blockOf.get(rule.sourceRef);
      const testable = at !== undefined && at > 0 && sourceAt !== undefined && sourceAt < runStart(at);
      if (testable) {
        const gate = gates.get(at) ?? { conditions: [], rules: [] };
        gate.conditions.push(...rule.conditions);
        gate.rules.push(rule);
        gates.set(at, gate);
      } else {
        this.reportRule(rule.entry, rule.index, false);
      }
    }
    for (const rule of [...gates.values()].flatMap((gate) => gate.rules)) {
      this.reportRule(rule.entry, rule.index, true);
    }

    const jump = (to: number): TSurveyBlockLogic => {
      const id = createId();
      this.ruleOwners.set(id, gates.get(to)?.rules.map((rule) => rule.entry.ref) ?? []);
      return {
        id,
        conditions: group("and", gates.get(to)?.conditions ?? []),
        actions: [{ id: createId(), objective: "jumpToBlock", target: blocks[to].id }],
      };
    };
    for (let at = 0; at < blocks.length; at += 1) {
      if (!gates.has(at + 1)) continue;
      const past = firstUngatedAfter(gates, at);
      // The block after the run, or the ending when the run ends the survey.
      const after = blocks[past]?.id ?? endingId ?? undefined;
      for (let next = at + 1; next < past; next += 1) logic[at].push(jump(next));
      if (after && logic[at].length > 0) fallback[at] = after;
    }
  }
}

type TGroupedBlock = TSurveyImportDraftBlock & { refs: string[]; section: string | null };

/**
 * The questions in blocks: one per section, a question starting a new block wherever routing needs one
 * to start or the one before it to end, and a question with no section a block of its own.
 */
const groupIntoBlocks = (
  elements: readonly { entry: TDocumentPlannedEntry; element: TSurveyImportDraftElement }[],
  { startsBlock, endsBlock }: TBoundaries
): TGroupedBlock[] => {
  const blocks: TGroupedBlock[] = [];
  let previous: TDocumentPlannedEntry | null = null;
  for (const { entry, element } of elements) {
    const current = blocks.at(-1);
    const joins =
      current !== undefined &&
      previous?.section === entry.section &&
      entry.section !== null &&
      !startsBlock.has(entry.ref) &&
      !endsBlock.has(previous.ref);
    if (joins) {
      current.elements.push(element);
      current.refs.push(entry.ref);
    } else {
      blocks.push({
        id: createId(),
        name: entry.section ?? `Block ${blocks.length + 1}`,
        elements: [element],
        refs: [entry.ref],
        section: entry.section,
      });
    }
    previous = entry;
  }
  return blocks;
};

/** A section split by routing keeps its name on every part, numbered: "Journey", "Journey (2)". */
const numberRepeatedNames = (blocks: TSurveyImportDraftBlock[]): void => {
  const nameCount = new Map<string, number>();
  for (const block of blocks) {
    const seen = (nameCount.get(block.name) ?? 0) + 1;
    nameCount.set(block.name, seen);
    if (seen > 1) block.name = `${block.name} (${seen})`;
  }
};

/** The first block after `at` that no gate leads to: where its run of conditional blocks ends. */
const firstUngatedAfter = (gates: ReadonlyMap<number, unknown>, at: number): number => {
  let past = at + 1;
  while (gates.has(past)) past += 1;
  return past;
};

/** Assemble the draft from the checked plan's entries, in document order. */
export async function assembleDocumentDraft(
  params: TAssembleDocumentDraftParams
): Promise<TSurveyImportAssembly> {
  const entries = params.entries.filter((entry) => !params.excludedRefs?.has(entry.ref));
  const texts = await sanitizeImportTexts(
    {
      texts: collectTexts(entries),
      defaultLanguage: params.languages.defaultLanguage,
      endingKey: null,
      questionLabel: (ref) => entries.find((entry) => entry.ref === ref)?.label ?? ref,
    },
    params.signal
  );
  return new DocumentDraftBuilder({ ...params, entries }, texts).build();
}
