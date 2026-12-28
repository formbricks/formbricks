import { createId } from "@paralleldrive/cuid2";
import { ZEndingCardUrl } from "@formbricks/types/common";
import { toSafeIdentifier } from "@formbricks/types/safe-identifier";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import type { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { getTextContent, validateId } from "@formbricks/types/surveys/validation";
import { disambiguateLabels } from "../core/choice-labels";
import { getDefaultEndingTexts } from "../core/default-ending";
import type {
  TDraftChoice,
  TDraftElementBase,
  TSurveyImportAssembly,
  TSurveyImportDraft,
  TSurveyImportDraftElement,
  TSurveyImportDraftEnding,
  TSurveyImportLocaleText,
} from "../core/draft";
import { createSlicer } from "../core/event-loop";
import { SurveyImportIdRegistry, findFreeSuffixedName, isObjectMemberName } from "../core/id-registry";
import { type TImportCodeSource, applyImportCodes } from "../core/import-codes";
import { languageSettingsFor } from "../core/language-settings";
import { type TSurveyImportPipelineIssue, joinOptionNames } from "../core/report";
import { type TSanitizedTexts, sanitizeName } from "../core/sanitize-text";
import { type TPipedTextContext, replacePipedText } from "./piped-text";
import { type TQsfCheckedPlan, type TQsfPlannedQuestion, sliderPoints } from "./plan-checks";
import { QSF_PLAN_ADDRESS_FIELDS, QSF_PLAN_CONTACT_FIELDS, type TQsfPlanFormField } from "./plan-schema";
import type { TQsfQuestion, TQsfSurvey, TQsfTextKey } from "./qsf-model";

/**
 * The assembly (ENG-3654): the checked plan and the sanitized texts become the draft the dialog sends
 * to `POST /api/v3/surveys` — the locale-keyed request shape, not the internal `default` key.
 *
 * Every text is copied by key from the file; the plan only says where. Ids are the import's own and
 * random: element ids from `SurveyImportIdRegistry`, every choice, row, column, block and ending id from
 * `createId()`. Export tags become question codes and `RecodeValues` answer codes (ADR 0106). Nothing from the plan or the file becomes a URL except the end-of-survey redirect,
 * and only when the organization's plan allows external URLs.
 */

/**
 * Whether a text shows anything, as the create's check reads it (`getTextContent`). That parses the
 * text as HTML twice; a text with no `<` cannot hold an element, so for it the answer is its trimmed
 * self, and most texts — every plain option and translation — skip the parse.
 */
const hasTextContent = (text: string): boolean =>
  text.includes("<") ? getTextContent(text).length > 0 : text.trim().length > 0;

export interface TAssembleQsfDraftParams {
  survey: TQsfSurvey;
  texts: TSanitizedTexts;
  plan: TQsfCheckedPlan;
  workspaceId: string;
  /**
   * The draft's name, its "(imported)" suffix in the importing user's language included, from
   * `getImportedSurveyName`: the create strips that suffix and applies it again, so it must be the
   * user's, as the document lane's is.
   */
  name: string;
  allowExternalUrls: boolean;
  /** Questions the final gate refused on a first pass. */
  excludedRefs?: ReadonlySet<string>;
  /**
   * Questions cut from the survey before planning, to fit the create's body. Like the ones the gate
   * refused, a pipe to one shows the recall fallback, with a report line.
   */
  cutRefs?: ReadonlySet<string>;
  /** Stops assembly between questions when it fires. */
  signal?: AbortSignal;
}

const LONG_ANSWER_SELECTORS = new Set(["ML", "ESTB"]);
const MAX_HIDDEN_FIELD_ID_LENGTH = 64;

/**
 * Embedded data names → hidden field ids. A name Formbricks refuses for a new field — reserved, not a
 * safe identifier, or an `Object.prototype` member, which `isSafeIdentifier` admits — is renamed and
 * reported: to its safe form, then that with `_field`, then `_field_2`, `_field_3`, …, and last to
 * `field_2`, `field_3`, ….
 *
 * Every search is bounded by the names already taken, so the renaming always ends: the candidates of
 * one search are distinct and well-formed (each fits the length, and a safe stem keeps it safe), so at
 * most one more than the ids taken can be refused. It never spins on a file's names (ENG-3654 review:
 * 11 long names with the same first 56 characters used to).
 */
export function buildHiddenFields(names: string[]): {
  fieldIds: string[];
  idByName: Map<string, string>;
  issues: TSurveyImportPipelineIssue[];
} {
  const fieldIds: string[] = [];
  const taken = new Set<string>();
  const idByName = new Map<string, string>();
  const issues: TSurveyImportPipelineIssue[] = [];
  // Duplicates are checked against `taken`, in O(1); `validateId` only checks the name itself.
  const isFree = (id: string) =>
    id.length > 0 &&
    id.length <= MAX_HIDDEN_FIELD_ID_LENGTH &&
    !taken.has(id.toLowerCase()) &&
    !isObjectMemberName(id) &&
    validateId(id, [], [], [], [], { requireSafeIdentifier: true }) === null;
  const suffixed = (stem: string, separator: string) =>
    findFreeSuffixedName(stem, {
      separator,
      maxLength: MAX_HIDDEN_FIELD_ID_LENGTH,
      maxAttempts: taken.size + 1,
      isFree,
    });

  const rename = (name: string): string => {
    const base =
      toSafeIdentifier(name).slice(0, MAX_HIDDEN_FIELD_ID_LENGTH - 8) || `field_${fieldIds.length + 1}`;
    const renamed =
      [base, `${base}_field`].find((candidate) => isFree(candidate)) ??
      suffixed(base, "_field_") ??
      suffixed("field", "_");
    if (renamed === null) throw new Error("The QSF import found no free hidden field id");
    return renamed;
  };

  for (const name of names) {
    const id = isFree(name) ? name : rename(name);
    if (id !== name) {
      issues.push({ code: "field_renamed", severity: "warning", params: { from: name, to: id } });
    }
    fieldIds.push(id);
    taken.add(id.toLowerCase());
    idByName.set(name, id);
  }

  return { fieldIds, idByName, issues };
}

/** How a multiple choice question shuffles: never its special choices, which stay last. */
const choiceShuffle = (randomized: boolean, hasSpecial: boolean): "none" | "all" | "exceptLast" => {
  if (!randomized) return "none";
  return hasSpecial ? "exceptLast" : "all";
};

class QsfAssembler {
  private readonly issues: TSurveyImportPipelineIssue[] = [];
  private readonly languageCodes: string[];
  private readonly surveyLanguages: TSurveyLanguage[];
  /** Texts each language is missing. A language missing any is imported turned off. */
  private readonly missingCounts = new Map<string, number>();
  private readonly elementIdByRef = new Map<string, string>();
  private readonly blockIndexByRef = new Map<string, number>();
  /** The form field each choice of a Form fields question became, by its text key. */
  private readonly formFieldIdByKey = new Map<TQsfTextKey, string>();
  private hiddenFieldIdByName = new Map<string, string>();
  /** What the file says about each element's codes, by element id. */
  private readonly codeSources = new Map<string, TImportCodeSource>();

  constructor(private readonly params: TAssembleQsfDraftParams) {
    const { survey } = params;
    this.languageCodes = [survey.defaultLanguage, ...survey.languages];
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

  async assemble(): Promise<TSurveyImportAssembly> {
    const { survey, plan, excludedRefs } = this.params;
    const slice = createSlicer(this.params.signal);

    const hidden = buildHiddenFields(survey.embeddedDataNames);
    this.hiddenFieldIdByName = hidden.idByName;
    this.issues.push(...hidden.issues);

    // One block per Qualtrics page (ENG-3410), in flow order, holding the page's planned questions in
    // the page's own order. Built here rather than taken from the AI, so a page split across AI calls,
    // or a question that only a retry placed, still lands in its page's single block.
    const placedBlocks = survey.pages
      .map((page) => ({
        page,
        refs: page.questionRefs.filter((ref) => plan.questions.has(ref) && !excludedRefs?.has(ref)),
      }))
      .filter((block) => block.refs.length > 0);

    // First pass: every element's id and block — recall needs both up front.
    const registry = new SurveyImportIdRegistry(hidden.fieldIds);
    placedBlocks.forEach((block, blockIndex) => {
      for (const ref of block.refs) {
        const question = survey.questions.get(ref);
        if (!question) continue;
        this.elementIdByRef.set(ref, registry.next());
        this.blockIndexByRef.set(ref, blockIndex);
      }
    });

    const blocks: TSurveyImportDraft["blocks"] = [];
    const elementRefs: string[][] = [];
    for (const [blockIndex, { page, refs: pageRefs }] of placedBlocks.entries()) {
      const elements: TSurveyImportDraftElement[] = [];
      const refs: string[] = [];
      for (const ref of pageRefs) {
        const question = survey.questions.get(ref);
        const planned = plan.questions.get(ref);
        if (!question || !planned) continue;
        // A question with many options in many languages is thousands of texts: yield between them.
        await slice(); // NOSONAR(typescript:S9382) -- a deliberate yield every slice
        elements.push(this.buildElement(question, planned, blockIndex));
        refs.push(ref);
        this.reportQuestionLogic(question, planned);
      }
      const name = this.params.texts.byKey.get(page.blockNameKey)?.get(survey.defaultLanguage) ?? "";
      blocks.push({ id: createId(), name: name || `Block ${blockIndex + 1}`, elements });
      elementRefs.push(refs);
      // The page's branch and randomizer rules, on the page's first imported question.
      this.reportRules(page.logic.length, plan.pageNotes.get(page.id) ?? [], survey.questions.get(refs[0]));
    }

    // A page none of whose questions was imported still had its branch or randomizer: the user
    // rebuilds it around whatever replaces the page. No question to name, so its block's name instead.
    const placedPages = new Set(placedBlocks.map(({ page }) => page.id));
    for (const page of survey.pages) {
      if (placedPages.has(page.id) || page.logic.length === 0) continue;
      const blockName = this.params.texts.byKey.get(page.blockNameKey)?.get(survey.defaultLanguage) ?? "";
      this.reportRules(page.logic.length, plan.pageNotes.get(page.id) ?? [], undefined, blockName);
    }

    // Built before the languages are settled: an ending's missing translation turns its language off too.
    const endings = await this.buildEndings();
    for (const [language, count] of this.missingCounts) {
      this.issues.push({ code: "translation_missing", severity: "warning", params: { language, count } });
    }
    const languages = this.languageCodes.map((code, index) => ({
      code,
      default: index === 0,
      enabled: !this.missingCounts.has(code),
    }));
    // ENG-6782: an imported survey is never coded halfway.
    const coded = applyImportCodes(blocks, {
      embeddedDataNames: hidden.fieldIds,
      sources: this.codeSources,
    });
    this.issues.push(...coded.issues);

    return {
      document: {
        workspaceId: this.params.workspaceId,
        name: this.params.name,
        type: "link",
        status: "draft",
        defaultLanguage: survey.defaultLanguage,
        languages,
        blocks: coded.blocks,
        endings,
        hiddenFields: { enabled: hidden.fieldIds.length > 0, fieldIds: hidden.fieldIds },
        ...languageSettingsFor(languages.filter((language) => language.enabled).length),
      },
      issues: this.issues,
      elementRefs,
    };
  }

  /**
   * A text in every declared language. A missing or empty translation stays empty and is counted: v3
   * requires every declared language to be present, and the survey service only refuses an empty text
   * in an enabled language, so a language missing any text is imported turned off for the user to
   * complete in the editor.
   */
  private localize(
    key: TQsfTextKey,
    context: TPipedTextContext | null,
    piped: { removed: number },
    countMissing = true
  ): TSurveyImportLocaleText {
    const byLanguage = this.params.texts.byKey.get(key);
    const [defaultCode] = this.languageCodes;
    const convert = (text: string) => {
      const result = replacePipedText(text, context);
      piped.removed += result.removed;
      return result.text;
    };

    const defaultText = convert(byLanguage?.get(defaultCode) ?? "");
    const defaultShows = hasTextContent(defaultText);
    const localized: TSurveyImportLocaleText = { [defaultCode]: defaultText };
    for (const code of this.languageCodes.slice(1)) {
      const translated = byLanguage?.get(code);
      const converted = translated === undefined ? "" : convert(translated);
      localized[code] = hasTextContent(converted) ? converted : "";
      if (countMissing && !hasTextContent(converted) && defaultShows) {
        this.missingCounts.set(code, (this.missingCounts.get(code) ?? 0) + 1);
      }
    }
    return localized;
  }

  /** Left-out options as a report line names them: their default-language text, a few, each short. */
  private optionNames(keys: TQsfTextKey[]): string {
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- Show a placeholder for empty option text too.
    return joinOptionNames(keys.map((key) => this.params.texts.plainDefault.get(key) || "…"));
  }

  /** The same fixed text in every language, for a label the file left empty. */
  private uniform(text: string): TSurveyImportLocaleText {
    return Object.fromEntries(this.languageCodes.map((code) => [code, text]));
  }

  /**
   * Replace whatever is empty after sanitizing with `fallback`, in that language only — but only where
   * the file left the text itself empty. A translation missing beside a default text stays empty: its
   * language is imported turned off (see `localize`).
   */
  private filled(
    text: TSurveyImportLocaleText,
    fallback: string
  ): { text: TSurveyImportLocaleText; filled: boolean } {
    let filled = false;
    const result: TSurveyImportLocaleText = {};
    const [defaultCode] = this.languageCodes;
    const defaultShows = hasTextContent(text[defaultCode] ?? "");
    for (const code of this.languageCodes) {
      const value = text[code] ?? "";
      if (hasTextContent(value) || (defaultShows && code !== defaultCode)) {
        result[code] = value;
      } else {
        result[code] = fallback;
        filled = true;
      }
    }
    return { text: result, filled };
  }

  private recallContext(blockIndex: number): TPipedTextContext {
    return {
      // Only an element of an earlier block: its answer exists by the time this text shows.
      recallElement: (ref, choiceId) =>
        (this.blockIndexByRef.get(ref) ?? Number.POSITIVE_INFINITY) < blockIndex
          ? this.recallId(ref, choiceId)
          : null,
      hiddenField: (name) => this.hiddenFieldIdByName.get(name) ?? null,
      cutQuestion: (ref) => this.isCut(ref),
    };
  }

  /** What a pipe to the question recalls: its element, or one field of it when it became a form. */
  private recallId(ref: string, choiceId: string | undefined): string | null {
    const elementId = this.elementIdByRef.get(ref);
    if (elementId === undefined) return null;
    if (this.params.plan.questions.get(ref)?.type !== "formFields") return elementId;
    const key = choiceId && this.params.survey.questions.get(ref)?.formChoiceKeys?.get(choiceId);
    const fieldId = key ? this.formFieldIdByKey.get(key) : undefined;
    return fieldId ? toFormFieldPath(elementId, fieldId) : null;
  }

  /** For a text that does not render recall (a label): no pipe is recalled, a cut one shows the fallback. */
  private labelContext(): TPipedTextContext {
    return { recallElement: () => null, hiddenField: () => null, cutQuestion: (ref) => this.isCut(ref) };
  }

  /** Whether the import cut the question: to fit the create's body, or because the create refused it. */
  private isCut(ref: string): boolean {
    return this.params.cutRefs?.has(ref) === true || this.params.excludedRefs?.has(ref) === true;
  }

  private buildOptions(keys: TQsfTextKey[], piped: { removed: number }): TDraftChoice[] {
    return keys.map((key, index) => ({
      id: createId(),
      label: this.filled(this.localize(key, this.labelContext(), piped), String(index + 1)).text,
    }));
  }

  private buildElement(
    question: TQsfQuestion,
    planned: TQsfPlannedQuestion,
    blockIndex: number
  ): TSurveyImportDraftElement {
    const piped = { removed: 0 };
    const tag = question.exportTag;
    const headline = this.filled(
      this.localize(question.textKey, this.recallContext(blockIndex), piped),
      sanitizeName(tag) || question.ref
    );
    if (headline.filled) {
      this.issues.push({
        code: "headline_fallback",
        severity: "warning",
        questionTag: tag,
        questionRef: question.ref,
      });
    }

    const base: TDraftElementBase = {
      id: this.elementIdByRef.get(question.ref) ?? question.ref,
      headline: headline.text,
      required: planned.required,
      isDraft: true,
    };
    let renamedLabels = false;
    const options = (keys: TQsfTextKey[]) => {
      const items = this.buildOptions(keys, piped);
      if (disambiguateLabels(items, this.languageCodes, this.surveyLanguages)) renamedLabels = true;
      return items;
    };

    const answerCodes = new Map<string, string>();
    const recodeByKey = new Map<TQsfTextKey, string>();
    for (const option of [...question.choices, ...question.answers]) {
      if (option.recode !== undefined) recodeByKey.set(option.key, option.recode);
    }
    const keepRecodes = (items: readonly TDraftChoice[], keys: readonly TQsfTextKey[]) => {
      items.forEach((item, index) => {
        const recode = recodeByKey.get(keys[index]);
        if (recode !== undefined) answerCodes.set(item.id, recode);
      });
    };

    const element = this.buildTyped(question, planned, base, options, piped, keepRecodes);
    this.codeSources.set(base.id, {
      questionRef: question.ref,
      questionTag: tag,
      label: question.exportTagMissing ? null : tag,
      answerCodes,
    });
    if (planned.leftOut.length > 0) {
      this.issues.push({
        code: "options_left_out",
        severity: "warning",
        questionTag: tag,
        questionRef: question.ref,
        params: { count: planned.leftOut.length, options: this.optionNames(planned.leftOut) },
      });
    }
    const points = sliderPoints(question.slider);
    if (element.type === "rating" && points !== null && points !== element.range) {
      this.issues.push({
        code: "scale_changed",
        severity: "warning",
        questionTag: tag,
        questionRef: question.ref,
        params: { from: points, to: element.range },
      });
    }
    if (element.type === "matrix" && question.subSelector === "MultipleAnswer") {
      this.issues.push({
        code: "matrix_single_answer",
        severity: "warning",
        questionTag: tag,
        questionRef: question.ref,
      });
    }

    if (piped.removed > 0) {
      this.issues.push({
        code: "piped_text_removed",
        severity: "warning",
        questionTag: tag,
        questionRef: question.ref,
        params: { count: piped.removed },
      });
    }
    if (renamedLabels) {
      this.issues.push({
        code: "choice_label_renamed",
        severity: "info",
        questionTag: tag,
        questionRef: question.ref,
      });
    }
    return element;
  }

  private buildTyped(
    question: TQsfQuestion,
    planned: TQsfPlannedQuestion,
    base: TDraftElementBase,
    options: (keys: TQsfTextKey[]) => TDraftChoice[],
    piped: { removed: number },
    /** Notes each option's `RecodeValues` entry, by the text keys the options were built from. */
    keepRecodes: (items: readonly TDraftChoice[], keys: readonly TQsfTextKey[]) => void
  ): TSurveyImportDraftElement {
    switch (planned.type) {
      case "openText":
        return {
          ...base,
          type: "openText",
          inputType: planned.inputType,
          longAnswer: question.selector !== null && LONG_ANSWER_SELECTORS.has(question.selector),
          charLimit: { enabled: false },
        };
      case "multipleChoiceSingle":
      case "multipleChoiceMulti": {
        const regular = planned.choices.filter((choice) => !choice.special);
        const special = (role: "other" | "none") =>
          planned.choices.filter((choice) => choice.special === role);
        // Formbricks keeps the special choices last, other before none, under fixed ids.
        const ordered = [...regular, ...special("other"), ...special("none")];
        const choices = options(ordered.map((choice) => choice.key)).map((choice, index) => {
          const role = ordered[index].special;
          return role ? { ...choice, id: role } : choice;
        });
        keepRecodes(
          choices,
          ordered.map((choice) => choice.key)
        );
        return {
          ...base,
          type: planned.type,
          choices,
          shuffleOption: choiceShuffle(question.randomized, ordered.length !== regular.length),
          displayType: question.selector === "DL" ? "dropdown" : "list",
        };
      }
      case "ranking": {
        const keys = planned.choices.map((choice) => choice.key);
        const choices = options(keys);
        keepRecodes(choices, keys);
        return { ...base, type: "ranking", choices, shuffleOption: question.randomized ? "all" : "none" };
      }
      case "matrix": {
        const columns = options(planned.columns);
        keepRecodes(columns, planned.columns);
        return { ...base, type: "matrix", rows: options(planned.rows), columns, shuffleOption: "none" };
      }
      case "nps":
        return { ...base, type: "nps", isColorCodingEnabled: false };
      case "rating":
      case "csat":
      case "ces":
        return {
          ...base,
          type: planned.type,
          scale: planned.scale ?? "number",
          range: planned.range ?? 5,
          isColorCodingEnabled: false,
        };
      case "date":
        return { ...base, type: "date", format: planned.format ?? "M-d-y" };
      case "fileUpload":
        return { ...base, type: "fileUpload", allowMultipleFiles: false };
      case "signature":
        // Qualtrics' Signature question lets the respondent sign or type, as ours does.
        return { ...base, type: "signature", allowTypedSignature: true };
      case "contactInfo":
      case "address": {
        const keyByField = new Map(planned.contactFields.map((field) => [field.field, field.key]));
        const formFields: readonly TQsfPlanFormField[] =
          planned.type === "address" ? QSF_PLAN_ADDRESS_FIELDS : QSF_PLAN_CONTACT_FIELDS;
        const fields = Object.fromEntries(
          formFields.map((field, index) => {
            const key = keyByField.get(field);
            return [
              field,
              key
                ? {
                    show: true,
                    required: planned.required,
                    placeholder: this.filled(
                      this.localize(key, this.labelContext(), piped),
                      String(index + 1)
                    ).text,
                  }
                : { show: false, required: false, placeholder: this.uniform("") },
            ];
          })
        );
        return planned.type === "address"
          ? ({ ...base, type: "address", ...fields } as TSurveyImportDraftElement)
          : ({ ...base, type: "contactInfo", ...fields } as TSurveyImportDraftElement);
      }
      case "formFields":
        return {
          ...base,
          type: "formFields",
          fields: planned.formFields.map(({ key, inputType }, index) => {
            const id = createId();
            this.formFieldIdByKey.set(key, id);
            return {
              id,
              label: this.filled(this.localize(key, this.labelContext(), piped), String(index + 1)).text,
              required: planned.required,
              inputType,
            };
          }),
        };
      case "consent":
        return {
          ...base,
          type: "consent",
          label: this.filled(
            this.localize(planned.labelKey ?? "", this.labelContext(), piped),
            getTextContent(base.headline[this.languageCodes[0]] ?? "") || "1"
          ).text,
        };
      case "cta":
        return { ...base, type: "cta", required: false, buttonExternal: false };
    }
    throw new Error("Unhandled planned question type", { cause: planned.type satisfies never });
  }

  /**
   * One `logic_not_imported` line per rule the question had. The AI's notes describe them; a rule it
   * wrote no note for still gets a line, and notes beyond the rule count are dropped, so the AI can
   * neither hide a rule nor add lines of its own.
   */
  private reportQuestionLogic(question: TQsfQuestion, planned: TQsfPlannedQuestion): void {
    this.reportRules(question.logic.length, planned.notes, question);
  }

  private reportRules(
    ruleCount: number,
    notes: string[],
    /** The question the lines are filed under: the rule's own, or the first of the page it gates. */
    question: TQsfQuestion | undefined,
    blockName?: string
  ): void {
    for (let index = 0; index < ruleCount; index++) {
      const params = {
        ...(notes[index] ? { description: notes[index] } : {}),
        ...(blockName ? { block: blockName } : {}),
      };
      this.issues.push({
        code: "logic_not_imported",
        severity: "warning",
        ...(question ? { questionTag: question.exportTag, questionRef: question.ref } : {}),
        ...(Object.keys(params).length > 0 ? { params } : {}),
      });
    }
  }

  /**
   * The end of the survey. A redirect replaces the message, as in Qualtrics, but only when the
   * organization's plan allows external URLs — the create checks that too — and the URL is one an
   * ending may hold.
   */
  private async buildEndings(): Promise<TSurveyImportDraftEnding[]> {
    const { survey, allowExternalUrls } = this.params;
    const url = survey.endRedirectUrl;
    if (url) {
      const host = allowExternalUrls ? redirectHost(url) : null;
      if (host) {
        // The label only names the ending in the editor, and the survey service requires one. The
        // host says where it goes without the import writing text of its own.
        return [{ id: createId(), type: "redirectToUrl", url, label: host }];
      }
      this.issues.push({ code: "external_url_removed", severity: "warning" });
    }

    if (!survey.endMessageKey) return [await this.defaultEnding()];
    const piped = { removed: 0 };
    // Not counted as missing: a Qualtrics export never holds the end message's translations, so
    // counting them would turn off every other language of a fully translated survey.
    const headline = this.localize(
      survey.endMessageKey,
      this.recallContext(Number.POSITIVE_INFINITY),
      piped,
      false
    );
    if (piped.removed > 0) {
      // No question to name: the line says it is about the ending.
      this.issues.push({
        code: "piped_text_removed",
        severity: "warning",
        params: { count: piped.removed, subject: "ending" },
      });
    }
    const defaultHeadline = headline[survey.defaultLanguage] ?? "";
    if (!hasTextContent(defaultHeadline)) return [await this.defaultEnding()];

    // A language without the message gets Formbricks' own thank-you, else the default language's text.
    const thanks = await getDefaultEndingTexts(this.languageCodes);
    const standIns: string[] = [];
    for (const [index, code] of this.languageCodes.entries()) {
      if (index === 0 || hasTextContent(headline[code] ?? "")) continue;
      headline[code] = thanks[index]?.headline ?? defaultHeadline;
      standIns.push(code);
    }
    this.reportEndingStandIns(standIns);
    return [{ id: createId(), type: "endScreen", headline }];
  }

  /** One line naming the languages whose ending shows a stand-in text, for the user to check. */
  private reportEndingStandIns(languages: string[]): void {
    if (languages.length === 0) return;
    this.issues.push({
      code: "ending_not_translated",
      severity: "warning",
      params: { subject: "ending", languages: languages.join(", ") },
    });
  }

  /**
   * The ending the editor gives a new survey, without its link, reported: a file with no end message
   * of its own relied on Qualtrics' default one, and a survey with no ending should not be published.
   * A language Formbricks has no strings for shows the default language's, named in the report.
   */
  private async defaultEnding(): Promise<TSurveyImportDraftEnding> {
    this.issues.push({ code: "ending_added", severity: "info", params: { subject: "ending" } });
    const texts = await getDefaultEndingTexts(this.languageCodes);
    // The default language always has a text: its own, else English.
    const fallback = texts[0] ?? { headline: "", subheader: "" };
    const headline: TSurveyImportLocaleText = {};
    const subheader: TSurveyImportLocaleText = {};
    const standIns: string[] = [];
    for (const [index, code] of this.languageCodes.entries()) {
      const text = texts[index] ?? fallback;
      if (!texts[index]) standIns.push(code);
      headline[code] = text.headline;
      subheader[code] = text.subheader;
    }
    this.reportEndingStandIns(standIns);
    return { id: createId(), type: "endScreen", headline, subheader };
  }
}

/**
 * The host of a redirect an ending may hold, or `null`. Recall tokens and piped text are refused
 * outright: in the file they are its own text, and in a URL they would become live references.
 */
function redirectHost(url: string): string | null {
  if (url.includes("#recall:") || url.includes("${") || !ZEndingCardUrl.safeParse(url).success) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export function assembleQsfDraft(params: TAssembleQsfDraftParams): Promise<TSurveyImportAssembly> {
  return new QsfAssembler(params).assemble();
}
