import { isLegacySayableComputedType } from "@formbricks/types/embedded-data-mapping";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { type TCodeIssue, validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { validateStartLogic } from "@formbricks/types/surveys/start-logic-validation";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getSurveyCtaUrlIssues, getSurveyMaxRankedIssues } from "@formbricks/types/surveys/validation-rules";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import { isInternalI18nString, isPlainObject } from "./guards";
import {
  getV3SurveyIntroducedPrecedenceInvalidParams,
  getV3SurveyPrecedenceInvalidParams,
  validateV3SurveyReferences,
} from "./reference-validation";
import type { TV3SurveyDocument } from "./schemas";
import { V3_SURVEY_TRANSLATABLE_METADATA_KEYS } from "./translation-fields";

export type TV3SurveyDocumentValidationResult =
  | { valid: true; invalidParams: [] }
  | { valid: false; invalidParams: InvalidParam[] };

/**
 * The configured non-default languages a translatable field must carry a key for, and those whose
 * blank text counts as missing: the enabled ones of a survey that is not a draft. A disabled language
 * may hold blank text (an import turns a language off for texts the source lacked), and so may a draft
 * (the editor autosaves it leniently and checks before it goes live, and the publishing patch runs
 * this check on the survey as it will be).
 */
type TTranslationLanguages = { codes: string[]; blankIsMissing: ReadonlySet<string> };

function getConfiguredTranslationLanguages(document: TV3SurveyDocument): TTranslationLanguages {
  const defaultLanguage = document.defaultLanguage.toLowerCase();
  const codes = new Set<string>();
  const blankIsMissing = new Set<string>();

  document.languages.forEach((language) => {
    const code = language.code;
    if (code.toLowerCase() !== defaultLanguage) {
      codes.add(code);
      if (language.enabled && document.status !== "draft") blankIsMissing.add(code);
    }
  });

  return { codes: Array.from(codes.values()), blankIsMissing };
}

function getDeclaredLanguageCodeSet(document: TV3SurveyDocument): Set<string> {
  return new Set([
    document.defaultLanguage.toLowerCase(),
    ...document.languages.map((language) => language.code.toLowerCase()),
  ]);
}

function addUnsupportedLocaleIssues(
  value: unknown,
  path: string,
  declaredLanguageCodes: Set<string>,
  issues: InvalidParam[]
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      addUnsupportedLocaleIssues(
        entry,
        path ? `${path}.${index}` : String(index),
        declaredLanguageCodes,
        issues
      )
    );
    return;
  }

  if (!isPlainObject(value)) {
    return;
  }

  if (isInternalI18nString(value)) {
    Object.keys(value).forEach((languageCode) => {
      if (languageCode !== "default" && !declaredLanguageCodes.has(languageCode.toLowerCase())) {
        issues.push({
          name: `${path}.${languageCode}`,
          reason: `Language '${languageCode}' must be declared in languages before it can be used in translatable content`,
          code: "unsupported_locale",
          identifier: languageCode,
          referenceType: "language",
        });
      }
    });
    return;
  }

  Object.entries(value).forEach(([key, entry]) =>
    addUnsupportedLocaleIssues(entry, path ? `${path}.${key}` : key, declaredLanguageCodes, issues)
  );
}

// Rich text is HTML: `<p></p>` is as blank as `""`, which is how the editor and the survey service judge it.
const isBlankText = (text: string): boolean => getTextContent(text).trim() === "";

/**
 * Whether `languageCode` has no text for this translatable field. Absent is always missing. Blank
 * (`""`, whitespace, empty rich text) is missing too, as in the editor (`isLabelValidForAllLanguages`),
 * when the language is in `blankIsMissing` and the default language's text (`default`) is not blank:
 * an optional text left empty everywhere is how the editor stores "no text".
 */
function isMissingTranslation(
  value: TI18nString,
  languageCode: string,
  languages: TTranslationLanguages
): boolean {
  const text = value[languageCode];
  if (text === undefined) return true;
  return languages.blankIsMissing.has(languageCode) && isBlankText(text) && !isBlankText(value.default);
}

function addMissingTranslationIssues(
  value: unknown,
  path: string,
  languages: TTranslationLanguages,
  issues: InvalidParam[]
): void {
  if (languages.codes.length === 0) {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      addMissingTranslationIssues(entry, path ? `${path}.${index}` : String(index), languages, issues)
    );
    return;
  }

  if (!isPlainObject(value)) {
    return;
  }

  if (isInternalI18nString(value)) {
    languages.codes.forEach((languageCode) => {
      if (isMissingTranslation(value, languageCode, languages)) {
        issues.push({
          name: path,
          reason: `Translatable field is missing configured language '${languageCode}'`,
          code: "missing_translation",
          identifier: languageCode,
          referenceType: "language",
          missingId: languageCode,
        });
      }
    });
    return;
  }

  Object.entries(value).forEach(([key, entry]) =>
    addMissingTranslationIssues(entry, path ? `${path}.${key}` : key, languages, issues)
  );
}

function getV3SurveyLanguageInvalidParams(document: TV3SurveyDocument): InvalidParam[] {
  const declaredLanguageCodes = getDeclaredLanguageCodeSet(document);
  const languages = getConfiguredTranslationLanguages(document);
  const issues: InvalidParam[] = [];

  if (isPlainObject(document.metadata)) {
    V3_SURVEY_TRANSLATABLE_METADATA_KEYS.forEach((key) =>
      addUnsupportedLocaleIssues(document.metadata[key], `metadata.${key}`, declaredLanguageCodes, issues)
    );
  }
  addUnsupportedLocaleIssues(document.welcomeCard, "welcomeCard", declaredLanguageCodes, issues);
  addUnsupportedLocaleIssues(document.blocks, "blocks", declaredLanguageCodes, issues);
  addUnsupportedLocaleIssues(document.endings, "endings", declaredLanguageCodes, issues);

  if (isPlainObject(document.metadata)) {
    V3_SURVEY_TRANSLATABLE_METADATA_KEYS.forEach((key) =>
      addMissingTranslationIssues(document.metadata[key], `metadata.${key}`, languages, issues)
    );
  }
  addMissingTranslationIssues(document.welcomeCard, "welcomeCard", languages, issues);
  addMissingTranslationIssues(document.blocks, "blocks", languages, issues);
  addMissingTranslationIssues(document.endings, "endings", languages, issues);

  return issues;
}

export function getV3SurveyMediaInvalidParams(blocks: TV3SurveyDocument["blocks"]): InvalidParam[] {
  const validation = checkForInvalidMediaInBlocks(blocks);

  if (validation.ok) {
    return [];
  }

  return [
    {
      name: "blocks",
      reason: validation.error.message,
    },
  ];
}

/** Every media URL the media check reads, in block/element order — what decides whether it can change. */
function getMediaFingerprint(blocks: ReadonlyArray<Pick<TSurveyBlock, "elements">>): string {
  return JSON.stringify(
    blocks.map((block) =>
      block.elements.map((element) => [
        element.imageUrl ?? null,
        element.videoUrl ?? null,
        "choices" in element && Array.isArray(element.choices)
          ? element.choices.map((choice) => ("imageUrl" in choice ? (choice.imageUrl ?? null) : null))
          : null,
      ])
    )
  );
}

/**
 * The media check for the patch family (ENG-3975): a survey whose stored media already fails it stays
 * patchable as long as the patch leaves every media URL where it was. Any media change is judged in full,
 * because the check reports only its first finding under `blocks` and cannot say which URL is new.
 */
export function getV3SurveyIntroducedMediaInvalidParams(
  blocks: TV3SurveyDocument["blocks"],
  baselineBlocks: ReadonlyArray<Pick<TSurveyBlock, "elements">>
): InvalidParam[] {
  if (getMediaFingerprint(blocks) === getMediaFingerprint(baselineBlocks)) {
    return [];
  }

  return getV3SurveyMediaInvalidParams(blocks);
}

/**
 * How strictly to apply the ordering rules (ENG-3069).
 *
 * `introduced` on the patch family (PATCH, block edit, reorder): only what the change adds is reported —
 * enforcing the full set would make a survey that already contains a forward recall unpatchable,
 * including by a request that never touches it. `skip` on create, which accepted these documents before
 * the rule existed (see `prepareV3SurveyCreate` for why that stays). `enforce` is kept for the rollout
 * that tightens create and is reached by no production caller today. The parameter is required rather
 * than defaulted so a new caller has to choose.
 */
export type TV3SurveyPrecedencePolicy =
  | { mode: "enforce" }
  | { mode: "introduced"; baseline: TV3SurveyDocument }
  | { mode: "skip" };

/**
 * ENG-3946: the steps of a respondent's path that lie on a loop, as `from→to` block keys. A step is a
 * `jumpToBlock` target, the logic fallback, or the next block — the same edges `surveyRefinement`'s
 * cycle check follows, so this agrees with create and the editor on what loops.
 *
 * Edges rather than blocks: a block that only *leads into* a loop is not on it, and a second loop between
 * blocks that already loop is still new. Comparing flagged block ids gets both wrong.
 */
function getCyclicFlowEdges(documentBlocks: TV3SurveyDocument["blocks"]): Map<string, number> {
  const blocks = documentBlocks;
  const keys = blocks.map((block, index) => block.id ?? `#${String(index)}`);
  const indexByKey = new Map(keys.map((key, index) => [key, index]));

  const successors = blocks.map((block, index) => {
    const targets = new Set<number>();
    const add = (key: string | undefined) => {
      const target = key === undefined ? undefined : indexByKey.get(key);
      if (target !== undefined) targets.add(target);
    };
    block.logic?.forEach((logic) =>
      logic.actions.forEach((action) => {
        if (action.objective === "jumpToBlock") add(action.target);
      })
    );
    add(block.logicFallback);
    if (index + 1 < blocks.length) targets.add(index + 1);
    return [...targets];
  });

  // Tarjan's strongly connected components: an edge lies on a loop exactly when both ends share one.
  const order = new Array<number>(blocks.length).fill(-1);
  const low = new Array<number>(blocks.length).fill(0);
  const component = new Array<number>(blocks.length).fill(-1);
  const stack: number[] = [];
  const onStack = new Array<boolean>(blocks.length).fill(false);
  let visited = 0;
  let components = 0;

  const connect = (node: number): void => {
    order[node] = visited;
    low[node] = visited;
    visited += 1;
    stack.push(node);
    onStack[node] = true;

    for (const next of successors[node]) {
      if (order[next] === -1) {
        connect(next);
        low[node] = Math.min(low[node], low[next]);
      } else if (onStack[next]) {
        low[node] = Math.min(low[node], order[next]);
      }
    }

    if (low[node] === order[node]) {
      let member: number | undefined;
      do {
        member = stack.pop() as number;
        onStack[member] = false;
        component[member] = components;
      } while (member !== node);
      components += 1;
    }
  };

  blocks.forEach((_, index) => {
    if (order[index] === -1) connect(index);
  });

  // Keyed by edge, valued by the index of the block it leaves — the block whose logic the caller fixes.
  const edges = new Map<string, number>();
  successors.forEach((targets, from) =>
    targets.forEach((to) => {
      if (component[from] === component[to]) edges.set(`${keys[from]}→${keys[to]}`, from);
    })
  );
  return edges;
}

/**
 * The loops to report under `precedence`, one param per block a looping step leaves. Create already
 * refuses every loop through the survey service's own write schema, which the patch family never runs —
 * so without this a reorder or a block edit stored a survey the editor then refuses to save. Same
 * message as that refinement, so a caller sees one wording whichever path caught it.
 *
 * `introduced` compares edges before and after, like the ordering rule: a survey that already loops
 * stays patchable by a request that leaves the loop alone, a request that removes it is accepted, and
 * one that adds a loop — even between blocks already on another — is refused. `skip` reports nothing,
 * because create's write schema already rejects every loop and would list each one twice.
 */
function getV3SurveyCyclicLogicInvalidParams(
  documentBlocks: TV3SurveyDocument["blocks"],
  precedence: TV3SurveyPrecedencePolicy
): InvalidParam[] {
  if (precedence.mode === "skip") {
    return [];
  }

  const edges = getCyclicFlowEdges(documentBlocks);
  const existing =
    precedence.mode === "introduced" ? getCyclicFlowEdges(precedence.baseline.blocks) : new Map();

  const offendingIndexes = new Set<number>();
  edges.forEach((from, edge) => {
    if (!existing.has(edge)) offendingIndexes.add(from);
  });

  return [...offendingIndexes]
    .sort((a, b) => a - b)
    .map((index) => ({
      name: `blocks.${String(index)}.logic`,
      reason: `Conditional Logic: Cyclic logic detected in block ${String(index + 1)} (${documentBlocks[index].name}).`,
    }));
}

/**
 * ENG-6778: question and answer code rules, for the write paths that skip `surveyRefinement` (PATCH,
 * block routes, MCP). The clashes are `duplicate_identifier`; a malformed code has no code of its
 * own and is reported by its reason, like the other value checks here.
 */
export function getV3SurveyCodeInvalidParams(document: TV3SurveyDocument): InvalidParam[] {
  const embeddedDataNames = [
    ...(document.hiddenFields?.fieldIds ?? []),
    ...(document.variables ?? []).map((variable) => variable.name),
  ];

  return validateSurveyCodes({ blocks: document.blocks, embeddedDataNames }).map(toCodeInvalidParam);
}

function toCodeInvalidParam(issue: TCodeIssue): InvalidParam {
  const name = issue.path.join(".");
  if (issue.kind === "invalid_format") {
    return { name, reason: issue.message };
  }

  return {
    name,
    reason: issue.message,
    code: "duplicate_identifier",
    identifier: issue.value,
    referenceType: "element",
  };
}

/**
 * ENG-7428: a ranking's Maximum ranked rule against its other rules and options, for the write paths
 * that skip `surveyRefinement` (PATCH, block routes, MCP). Same checks and wording as the refinement.
 */
export function getV3SurveyMaxRankedInvalidParams(document: TV3SurveyDocument): InvalidParam[] {
  return getSurveyMaxRankedIssues(
    document.blocks as unknown as Parameters<typeof getSurveyMaxRankedIssues>[0]
  ).map(({ path, message }) => ({ name: path.join("."), reason: message }));
}

/**
 * CTA button URL formatting, for the write paths that skip `surveyRefinement` (PATCH, block routes,
 * MCP). Same rule as the refinement; the invalid param's path names the element, so the reason carries
 * no element-location prefix.
 */
export function getV3SurveyCtaUrlInvalidParams(document: TV3SurveyDocument): InvalidParam[] {
  return getSurveyCtaUrlIssues(document.blocks).map(({ path, message }) => ({
    name: path.join("."),
    reason: message,
  }));
}

/**
 * ENG-6932: rules before the first question, judged by the same validator the editor and
 * `surveyRefinement` use (D3), since PATCH, the block routes and MCP skip the refinement. A jump to a
 * block or ending that does not exist is a `dangling_reference` on the action's `target`, like a
 * block rule's, and so is a Pre-select answer's question that does not exist; the rest (an action other than a jump or Set value, an answer read before anything is
 * answered, an unknown field) is reported by its reason at the exact path.
 *
 * A document without `embeddedFields` is judged against the stored typed rows, as the reference check
 * is: its legacy `variables` cannot carry a computed date or true/false field, so a rule that sets one
 * would read as naming a field that does not exist.
 */
export function getV3SurveyStartLogicInvalidParams(
  document: TV3SurveyDocument,
  storedEmbeddedFields?: readonly TV3TypedEmbeddedField[]
): InvalidParam[] {
  const embeddedFields = getDocumentTypedFields(document, storedEmbeddedFields);
  return validateStartLogic({ ...document, embeddedFields }).map((issue) => {
    const name = issue.path.join(".");
    const missing: unknown = issue.code === "custom" ? issue.params?.missingLogicDestination : undefined;
    const target = getStartLogicActionTarget(document, issue.path);
    if (missing === "jump" && target?.objective === "jumpToBlock") {
      return {
        name,
        reason: `Jump target '${target.id}' is not defined in blocks or endings`,
        code: "dangling_reference",
        identifier: target.id,
        referenceType: "block",
        missingId: target.id,
      };
    }
    // ENG-7437: the same report a block rule's Pre-select answer gets for a question that is gone.
    if (missing === "preselect" && target?.objective === "preselectAnswer") {
      return {
        name,
        reason: `Element id '${target.id}' is not defined in blocks`,
        code: "dangling_reference",
        identifier: target.id,
        referenceType: "element",
        missingId: target.id,
      };
    }
    return { name, reason: issue.message };
  });
}

/** The target of the start-rule action at `path`, for the jump and Pre-select answer actions. */
function getStartLogicActionTarget(
  document: TV3SurveyDocument,
  path: PropertyKey[]
): { objective: "jumpToBlock" | "preselectAnswer"; id: string } | undefined {
  const [, ruleIdx, , actionIdx] = path;
  if (typeof ruleIdx !== "number" || typeof actionIdx !== "number") return undefined;
  const action = document.startLogic[ruleIdx]?.actions[actionIdx];
  if (action?.objective === "jumpToBlock" || action?.objective === "preselectAnswer") {
    return { objective: action.objective, id: action.target };
  }
  return undefined;
}

type TV3TypedEmbeddedField = NonNullable<TV3SurveyDocument["embeddedFields"]>[number];

/**
 * The typed fields the reference check reads for a document without `embeddedFields` — a PATCH that
 * sent only `status`, `blocks` or the legacy keys. Its legacy `variables` cannot carry a computed date
 * (ENG-6935) or true/false (ENG-6973), so the stored survey's typed rows fill it in: the document's
 * `variables` with their types, the stored computed fields they leave out, and its hidden fields typed
 * as stored.
 */
function getDocumentTypedFields(
  document: TV3SurveyDocument,
  storedEmbeddedFields: readonly TV3TypedEmbeddedField[] | undefined
): TV3TypedEmbeddedField[] | undefined {
  if (document.embeddedFields !== undefined || storedEmbeddedFields === undefined) {
    return document.embeddedFields;
  }
  const variableIds = new Set(document.variables.map((variable) => variable.id));
  const storedIngested = new Map(
    storedEmbeddedFields
      .filter((field) => field.source === "ingested")
      .map((field) => [field.storageKey, field] as const)
  );

  return [
    ...document.variables.map(
      (variable): TV3TypedEmbeddedField => ({
        storageKey: variable.id,
        name: variable.name,
        source: "computed",
        dataType: variable.type === "number" ? "number" : "string",
      })
    ),
    ...storedEmbeddedFields.filter(
      (field) =>
        field.source === "computed" &&
        field.dataType !== undefined &&
        !isLegacySayableComputedType(field.dataType) &&
        field.storageKey !== undefined &&
        !variableIds.has(field.storageKey)
    ),
    ...(document.hiddenFields.fieldIds ?? []).map(
      (fieldId): TV3TypedEmbeddedField =>
        storedIngested.get(fieldId) ?? {
          storageKey: fieldId,
          name: fieldId,
          source: "ingested",
          dataType: "string",
        }
    ),
  ];
}

function toReferenceInput(
  document: TV3SurveyDocument,
  storedEmbeddedFields?: readonly TV3TypedEmbeddedField[]
) {
  return {
    blocks: document.blocks,
    endings: document.endings,
    hiddenFields: document.hiddenFields,
    metadata: document.metadata,
    variables: document.variables,
    welcomeCard: document.welcomeCard,
    embeddedFields: getDocumentTypedFields(document, storedEmbeddedFields),
  };
}

export interface TV3SurveyDocumentValidationOptions {
  /** The stored survey's typed Embedded Data rows, read when the document carries no `embeddedFields`. */
  storedEmbeddedFields?: readonly TV3TypedEmbeddedField[];
}

export function validateV3SurveyDocument(
  document: TV3SurveyDocument,
  precedence: TV3SurveyPrecedencePolicy,
  { storedEmbeddedFields }: TV3SurveyDocumentValidationOptions = {}
): TV3SurveyDocumentValidationResult {
  const languageInvalidParams = getV3SurveyLanguageInvalidParams(document);
  const mediaInvalidParams =
    precedence.mode === "introduced"
      ? getV3SurveyIntroducedMediaInvalidParams(document.blocks, precedence.baseline.blocks)
      : getV3SurveyMediaInvalidParams(document.blocks);
  const invalidParams = [...languageInvalidParams, ...mediaInvalidParams];

  const referenceInput = toReferenceInput(document, storedEmbeddedFields);
  const referenceValidation = validateV3SurveyReferences(referenceInput);

  if (!referenceValidation.ok) {
    invalidParams.push(...referenceValidation.invalidParams);
  }

  if (precedence.mode === "enforce") {
    invalidParams.push(...getV3SurveyPrecedenceInvalidParams(referenceInput));
  } else if (precedence.mode === "introduced") {
    invalidParams.push(
      ...getV3SurveyIntroducedPrecedenceInvalidParams(
        toReferenceInput(precedence.baseline, storedEmbeddedFields),
        referenceInput
      )
    );
  }

  invalidParams.push(
    ...getV3SurveyCyclicLogicInvalidParams(document.blocks, precedence),
    ...getV3SurveyCodeInvalidParams(document),
    ...getV3SurveyStartLogicInvalidParams(document, storedEmbeddedFields),
    ...getV3SurveyMaxRankedInvalidParams(document),
    ...getV3SurveyCtaUrlInvalidParams(document)
  );

  if (invalidParams.length > 0) {
    return {
      valid: false,
      invalidParams,
    };
  }

  return { valid: true, invalidParams: [] };
}
