import { normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import {
  type TPublishedLockViolation,
  type TPublishedLockViolationKind,
  type TUnlockedOptionText,
  getDateFormatLockViolations,
  getPublishedLockViolations,
} from "@formbricks/types/surveys/published-lock";
import type { TSurvey as TInternalSurvey } from "@formbricks/types/surveys/types";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import { surveyToV3Distribution, surveyToV3Targeting } from "./distribution";
import { settleV3EmbeddedFieldFormats, toV3SurveyEmbeddedFields } from "./embedded-fields";
import { isPlainObject } from "./guards";
import {
  getV3SurveyDefaultLanguage,
  getV3SurveyLanguages,
  normalizeV3SurveyWriteLanguageCode,
} from "./language";
import { type TV3SurveyLanguageRequest, deriveV3SurveyLanguageRequests } from "./languages";
import { fillPatchedBlocks, sendsSurveyContent } from "./patch-limits";
import {
  DEFAULT_V3_SURVEY_LANGUAGE,
  type TV3CreateSurveyBody,
  type TV3PatchSurveyBody,
  type TV3SurveyDocument,
  ZV3CreateSurveyBody,
  ZV3ExpectedUpdatedAt,
  createZV3PatchSurveyBodySchema,
  createZV3SurveyDocumentBaseSchema,
  formatV3ZodInvalidParams,
} from "./schemas";
import { getV3SurveyDocumentSizeIssue } from "./stored-size";
import {
  type TV3SurveyDocumentValidationOptions,
  type TV3SurveyDocumentValidationResult,
  type TV3SurveyPrecedencePolicy,
  validateV3SurveyDocument,
} from "./validation";

type TV3SurveyPrepareSuccess<TDocument> = {
  ok: true;
  document: TDocument;
  validation: Extract<TV3SurveyDocumentValidationResult, { valid: true }>;
  languageRequests: TV3SurveyLanguageRequest[];
  /**
   * ENG-3069: a round-tripped `updatedAt` doubles as an optimistic-concurrency precondition. It is
   * surfaced rather than verified here — the compare-and-set in executeV3SurveyPatch is what enforces it.
   */
  precondition?: { expectedUpdatedAt: Date };
  /**
   * ENG-7670: the brand kit a PATCH sent. Not part of the survey document, so it is taken out before the
   * merge; `patchV3Survey` checks it is usable in the survey's workspace and writes it.
   */
  brandKitId?: string;
};

type TV3SurveyPrepareFailure = {
  ok: false;
  validation: Extract<TV3SurveyDocumentValidationResult, { valid: false }>;
  /**
   * ENG-3070: whether the request or the *stored* survey is at fault. A stored survey that no longer
   * satisfies the v3 document contract fails every patch, including one that never touches the
   * offending field — and reporting that as `invalid_params` on paths the caller never sent reads as
   * a client error when it is a state error.
   *
   * `embeddedFields` (ENG-6930): the request's Embedded Data cannot be taken as sent — its two formats
   * disagree, or a field could never be stored. Decided from the body alone, so it answers 400.
   */
  origin?: "request" | "storedSurvey" | "embeddedFields";
};

export type TV3SurveyPrepareResult<TDocument> = TV3SurveyPrepareSuccess<TDocument> | TV3SurveyPrepareFailure;

function invalidPreparation(
  invalidParams: InvalidParam[],
  origin: NonNullable<TV3SurveyPrepareFailure["origin"]> = "request"
): TV3SurveyPrepareFailure {
  return {
    ok: false,
    validation: {
      valid: false,
      invalidParams,
    },
    origin,
  };
}

function validPreparation<TDocument extends TV3SurveyDocument>(
  document: TDocument,
  precedence: TV3SurveyPrecedencePolicy
): TV3SurveyPrepareResult<TDocument> {
  const validation = validateV3SurveyDocument(document, precedence);

  if (!validation.valid) {
    return invalidPreparation(validation.invalidParams);
  }

  return {
    ok: true,
    document,
    validation,
    languageRequests: deriveV3SurveyLanguageRequests(document),
  };
}

function getV3SurveyDocumentLanguages(survey: TInternalSurvey) {
  return getV3SurveyLanguages(survey, DEFAULT_V3_SURVEY_LANGUAGE).map(
    ({ code, default: isDefault, enabled }) => ({
      code,
      default: isDefault,
      enabled,
    })
  );
}

function getV3SurveyPatchAllowedLanguageCodes(survey: TInternalSurvey): string[] {
  return Array.from(
    new Set([
      ...getV3SurveyLanguages(survey, DEFAULT_V3_SURVEY_LANGUAGE).map(({ code }) => code),
      ...(survey.languages ?? []).map((surveyLanguage) => surveyLanguage.language.code),
    ])
  );
}

/**
 * Parse the stored survey into a v3 document — and deliberately stop there (ENG-3070).
 *
 * The stored document is never judged on its own. Running the semantic pass here and returning early
 * is what made a broken survey unpatchable: a request that *replaced* the offending field still died
 * on the stored copy of it, so "send corrected values" was impossible. Only the merged document is
 * validated, once, by the caller below.
 *
 * Shape failures still surface here, because there is no merged document to speak of if the stored
 * one will not parse — and those carry `storedSurvey` so they are reported as a state error.
 */
function parseStoredV3SurveyDocument(
  survey: TInternalSurvey,
  allowedLanguageCodes = getV3SurveyPatchAllowedLanguageCodes(survey)
): { ok: true; document: TV3SurveyDocument } | TV3SurveyPrepareFailure {
  if (Array.isArray(survey.questions) && survey.questions.length > 0) {
    return invalidPreparation(
      [
        {
          name: "survey",
          reason: "Legacy question-based surveys are not supported by the v3 survey management API",
        },
      ],
      "storedSurvey"
    );
  }

  const defaultLanguage = getV3SurveyDefaultLanguage(survey, DEFAULT_V3_SURVEY_LANGUAGE);
  // App surveys carry distribution/targeting; include them so the patch replacement-merge preserves
  // unspecified runtime settings (omitting the whole object on a patch keeps the stored values).
  const appFields =
    survey.type === "app"
      ? { distribution: surveyToV3Distribution(survey), targeting: surveyToV3Targeting(survey) }
      : {};
  const documentResult = createZV3SurveyDocumentBaseSchema({
    allowInternalDefaultTranslationKey: true,
    allowedLanguageCodes,
    fallbackDefaultLanguage: defaultLanguage,
    // The array caps are request bounds. A survey the editor built above one must stay editable
    // through v3 and MCP, so the stored document is parsed without them.
    boundArrays: false,
  }).safeParse({
    name: survey.name,
    status: survey.status,
    metadata: survey.metadata ?? {},
    defaultLanguage,
    languages: getV3SurveyDocumentLanguages(survey),
    showLanguageSwitch: survey.showLanguageSwitch ?? null,
    autoSelectLanguage: survey.autoSelectLanguage ?? null,
    welcomeCard: survey.welcomeCard,
    blocks: survey.blocks,
    endings: survey.endings,
    hiddenFields: survey.hiddenFields,
    variables: survey.variables,
    // ENG-6932: `null` (the column default) reads as no rules before the first question.
    startLogic: survey.startLogic ?? [],
    // ENG-3641: the stored CSS as source, so an omitted `customCss` merges to "unchanged" and the write
    // path compares normalized source rather than anything compiled.
    customCss: toCustomCssSource(survey.customCss),
    ...appFields,
  });

  if (!documentResult.success) {
    return invalidPreparation(formatV3ZodInvalidParams(documentResult.error, "survey"), "storedSurvey");
  }

  return { ok: true, document: documentResult.data };
}

const ARRAY_INDEX = /^\d+$/;

/** The `id` of an array item, when it has one. */
function getItemId(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const { id } = item as { id?: unknown };
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/**
 * Where an issue sits, keyed so it survives a move: every array index whose item carries an `id` (blocks,
 * endings, choices, logic items…) is replaced by that id, so removing or reordering items does not make an
 * untouched item's stored issue read as new, and a different item landing on the old index does not
 * inherit it. Element ids are meant to be unique across the survey, so a path inside an element is
 * anchored on the element alone and survives a move to another block; items that share an id share a key
 * (see the matching in `getIntroducedIssues`). An index whose item has no id stays as it is.
 */
function getIssueLocationKey(document: TV3SurveyDocument, path: string): string {
  const segments = path.split(".");
  let key: string[] = [];
  let value: unknown = document;
  segments.forEach((segment, index) => {
    const next =
      isPlainObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[segment] : undefined;
    const itemId = Array.isArray(value) && ARRAY_INDEX.test(segment) ? getItemId(next) : undefined;
    // JSON-encoded so an id holding `.` or `]` cannot spell another item's key.
    const anchor = itemId === undefined ? undefined : JSON.stringify(itemId);
    if (anchor && index === 3 && segments[0] === "blocks" && segments[2] === "elements") {
      key = [`element:${anchor}`];
    } else {
      key.push(anchor ? `[${anchor}]` : segment);
    }
    value = next;
  });
  return key.join(".");
}

/** Identity of a reported problem, stable across two validations of two documents. */
function invalidParamSignature(param: InvalidParam, document: TV3SurveyDocument): string {
  return `${getIssueLocationKey(document, param.name)}\u0000${param.code ?? ""}\u0000${param.identifier ?? ""}`;
}

/** A JSON value serialized with object keys sorted, so two equal values serialize identically. */
function toCanonicalJson(value: unknown): string {
  if (value === undefined) return "\u0000undefined";
  return JSON.stringify(value, (_key, item: unknown) =>
    isPlainObject(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item
  );
}

/** The issue's signature plus the value at its path: equal only for the same issue on an unchanged value. */
function getIssueMatchKey(param: InvalidParam, document: TV3SurveyDocument): string {
  return `${invalidParamSignature(param, document)}\u0000${toCanonicalJson(getValueAtPath(document, param.name))}`;
}

/** The value a reported path points at, or `undefined` once the path leaves the document. */
function getValueAtPath(document: TV3SurveyDocument, path: string): unknown {
  let value: unknown = document;
  for (const segment of path.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

/**
 * The issues a patch introduced: those the stored survey did not already have.
 *
 * Decided by delta, not by path prefix: validate the *stored* document too, and anything the merged
 * document reports that the stored one did not is the request's doing. An issue counts as pre-existing
 * only when the stored survey reports the same one *and* the value at its path is unchanged
 * (ENG-3975). The signature alone is not enough: replacing `blocks.0.elements.0` with a different
 * element that also lacks a translation reports the identical (path, code, identifier), and accepting
 * that would write a new problem while claiming the old one was left alone.
 *
 * The path-prefix heuristic this replaces was wrong in both directions, and only one had been
 * noticed. It needed a hand-carved exemption for `languages` (adding a locale reports
 * `missing_translation` under `blocks`/`endings`/`metadata`, keys the caller never sent), and it
 * still misattributed the symmetric case: reference validation walks the whole merged document, so a
 * request that submits only `blocks` — which is *every* call to the two block endpoints, since they
 * synthesize `{ blocks }` — got `storedSurvey` for damage it had just caused under `endings`,
 * `welcomeCard` or `metadata`.
 *
 * Cost is one extra validation, and only on a path that is already returning an error.
 *
 * Array indices are matched by the item's id (`getIssueLocationKey`), so a block, ending, element or
 * choice that the request only moved keeps its stored issues (ENG-2586). Known limits, both erring toward
 * refusing, the safer half: an item without an id is still matched by index, and an issue reported on
 * the later of two items — a duplicate question code sits on the second holder — moves to the other item
 * when the request swaps them, so it reads as new.
 */
function getIntroducedIssues(
  invalidParams: InvalidParam[],
  storedDocument: TV3SurveyDocument,
  patchedDocument: TV3SurveyDocument,
  validationOptions: TV3SurveyDocumentValidationOptions
): InvalidParam[] {
  // The stored document is validated under the *same* policy shape the caller judges the patched one
  // with, and that matters. `introduced` filters precedence violations on `violation.key`, which is
  // `recall|<scopeKey>|<recallId>` — a scope, not a path — while `invalidParamSignature` is
  // `<location>\0<code>\0<recallId>` (location: the path, item-id anchored). Two different lenses.
  // Under `enforce` here, `preExisting` would carry the stored survey's own precedence violations keyed
  // by location, and a violation the request genuinely introduced could match one of them: move a
  // different element into the index the old one occupied, recalling the same target, and the new
  // violation's (path, code, recallId) is identical to the old one's while its scope is not.
  //
  // Validating the stored document against itself introduces nothing, so no precedence violation enters
  // `preExisting` at all. That is the correct set: an `introduced`-mode precedence finding is by
  // definition the request's doing. Language and reference issues are unaffected by the policy and
  // still appear on both sides, which is what ENG-3070 actually needed.
  const storedValidation = validateV3SurveyDocument(
    storedDocument,
    { mode: "introduced", baseline: storedDocument },
    validationOptions
  );
  // Each stored issue's value is read at its own path in the stored document, and each patched issue's at
  // its path in the patched one, so a moved item is compared with itself. Counted as a multiset: items
  // that share an id share a key, so one stored occurrence excuses at most one patched one — otherwise a
  // stored duplicate id would excuse any number of new copies — and hashing keeps the match linear.
  const preExisting = new Map<string, number>();
  for (const param of storedValidation.invalidParams) {
    const key = getIssueMatchKey(param, storedDocument);
    preExisting.set(key, (preExisting.get(key) ?? 0) + 1);
  }

  return invalidParams.filter((param) => {
    const key = getIssueMatchKey(param, patchedDocument);
    const remaining = preExisting.get(key) ?? 0;
    if (remaining === 0) return true;
    preExisting.set(key, remaining - 1);
    return false;
  });
}

function mergeV3SurveyPatch(document: TV3SurveyDocument, patch: TV3PatchSurveyBody): TV3SurveyDocument {
  return {
    ...document,
    ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
  };
}

function getElementIds(document: TV3SurveyDocument): Set<string> {
  return new Set(document.blocks.flatMap((block) => block.elements.map((element) => element.id)));
}

function getImmutableElementIdIssues(
  currentDocument: TV3SurveyDocument,
  patchedDocument: TV3SurveyDocument
): InvalidParam[] {
  if (currentDocument.status === "draft") {
    return [];
  }

  const patchedElementIds = getElementIds(patchedDocument);
  const issues: InvalidParam[] = [];

  currentDocument.blocks.forEach((currentBlock) => {
    const patchedBlockIndex = patchedDocument.blocks.findIndex((block) => block.id === currentBlock.id);
    if (patchedBlockIndex === -1) {
      return;
    }

    const patchedBlock = patchedDocument.blocks[patchedBlockIndex];
    currentBlock.elements.forEach((currentElement, elementIndex) => {
      if (currentElement.isDraft || patchedElementIds.has(currentElement.id)) {
        return;
      }

      const patchedElement = patchedBlock.elements[elementIndex];
      if (!patchedElement || patchedElement.id === currentElement.id) {
        return;
      }

      issues.push({
        name: `blocks.${patchedBlockIndex}.elements.${elementIndex}.id`,
        reason: `Element id '${currentElement.id}' cannot be changed because the survey and element are no longer drafts`,
        code: "immutable_identifier",
        identifier: currentElement.id,
        referenceType: "element",
      });
    });
  });

  return issues;
}

const PUBLISHED_LOCK_INVALID_PARAM_CODES = {
  question_code_changed: "immutable_question_code",
  answer_code_changed: "immutable_answer_code",
  // A field code is the question code of one form field.
  field_code_changed: "immutable_question_code",
  question_type_changed: "immutable_question_type",
  option_text_changed: "immutable_option_text",
  option_text_emptied: "immutable_option_text",
  option_text_reused: "reused_option_text",
  option_text_rename_limit: "limit_exceeded",
  option_deleted: "immutable_option_deletion",
  date_format_changed: "immutable_date_format",
} as const satisfies Record<TPublishedLockViolationKind, InvalidParam["code"]>;

/**
 * ENG-6783: the published lock (ADR 0020) as v3 invalid params. Unlike `getImmutableElementIdIssues`
 * this matches by element id and option id against the stored document, so it holds for reordered and
 * moved elements, and it covers codes, question types and option text, not just element ids.
 */
export function getPublishedLockIssues(
  currentDocument: TV3SurveyDocument & Pick<TInternalSurvey, "highestQuestionNumber">,
  patchedDocument: TV3SurveyDocument,
  unlockedOptionTexts: readonly TUnlockedOptionText[] = [],
  allowedLanguageCodes?: readonly string[],
  { hasResponses = false }: Readonly<{ hasResponses?: boolean }> = {}
): InvalidParam[] {
  // ADR 0069: the wire names the default language by its code; the document keys its text `default`,
  // and every other language by the code the survey stores, which a label key resolves to the same way.
  const isDefaultLanguage = (language: string) =>
    normalizeLanguageCode(language)?.toLowerCase() ===
    normalizeLanguageCode(currentDocument.defaultLanguage)?.toLowerCase();
  // A language the survey cannot resolve unlocks nothing, so the lock refuses the change and names the
  // entry to send. Never the raw value: `default` is the document's internal key, not a language code.
  const unlocked = unlockedOptionTexts.flatMap((entry) => {
    const language = isDefaultLanguage(entry.language)
      ? "default"
      : normalizeV3SurveyWriteLanguageCode(entry.language, allowedLanguageCodes);
    return language ? [{ ...entry, language }] : [];
  });
  // The document keys the default language's text as `default`; the wire speaks its language code.
  const wireLanguage = (language: string) =>
    language === "default" ? currentDocument.defaultLanguage : language;
  // A refused option text names the entry that unlocks it, so an agent can ask the person and retry.
  const reasonOf = ({ message, unlock }: TPublishedLockViolation) =>
    unlock
      ? `${message} If the person agrees to change it, add ${JSON.stringify({ ...unlock, language: wireLanguage(unlock.language) })} to unlockedOptionTexts.`
      : message;
  // ENG-3944: a date question's order is locked by responses, not by the status.
  const violations = [
    ...getPublishedLockViolations(currentDocument, patchedDocument, { unlockedOptionTexts: unlocked }),
    ...(hasResponses ? getDateFormatLockViolations(currentDocument, patchedDocument) : []),
  ];
  return violations.map(
    (violation: TPublishedLockViolation): InvalidParam => ({
      name: (violation.languageCode === "default"
        ? [...violation.path.slice(0, -1), wireLanguage("default")]
        : violation.path
      ).join("."),
      reason: reasonOf(violation),
      code: PUBLISHED_LOCK_INVALID_PARAM_CODES[violation.kind],
      identifier: violation.optionId ?? violation.elementId,
      referenceType: "element",
    })
  );
}

/**
 * Server-owned fields that GET emits and PATCH used to reject outright (ENG-3069).
 *
 * A caller doing the obvious thing — fetch the survey, change one field, send it back — got a 400
 * naming eight fields it had not chosen to send, and had to learn a strip-list by trial and error.
 * These are now accepted and verified: echoing the value GET returned is a no-op, and changing one
 * is a 422 `read_only_field` rather than a silent ignore, so a genuine mistake still surfaces.
 *
 * They are split off the raw body *before* the patch schema runs. That matters for `defaultLanguage`:
 * the document normalizer uses a body-supplied `defaultLanguage` to interpret every i18n map, so
 * letting a mismatched one through would produce a confusing wall of locale errors before this
 * check could report the real problem.
 */
const READ_ONLY_PATCH_KEYS = [
  "id",
  "workspaceId",
  "type",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "defaultLanguage",
] as const;

type TReadOnlySplit = {
  issues: InvalidParam[];
  rest: Record<string, unknown>;
  precondition?: { expectedUpdatedAt: Date };
};

function readOnlyIssue(name: string, reason: string, submitted: unknown): InvalidParam {
  return {
    name,
    reason,
    code: "read_only_field",
    // The submitted value goes in `identifier`, never interpolated into `reason`.
    ...(typeof submitted === "string" ? { identifier: submitted } : {}),
  };
}

function sameInstant(submitted: unknown, stored: Date | null): boolean {
  if (stored === null) {
    return submitted === null;
  }
  return typeof submitted === "string" && new Date(submitted).getTime() === stored.getTime();
}

type TReadOnlyPatchKey = (typeof READ_ONLY_PATCH_KEYS)[number];

type TReadOnlyCheckContext = {
  survey: TInternalSurvey;
  storedDocument: TV3SurveyDocument;
};

/** Verify one echoed server-owned field: `null` when it matches, otherwise the issue to report. */
type TReadOnlyFieldCheck = (submitted: unknown, ctx: TReadOnlyCheckContext) => InvalidParam | null;

/**
 * `updatedAt` is absent on purpose — it is the one key that produces a precondition rather than a
 * comparison, so it is handled separately in the loop below.
 */
const READ_ONLY_FIELD_CHECKS: Record<Exclude<TReadOnlyPatchKey, "updatedAt">, TReadOnlyFieldCheck> = {
  id: (submitted, { survey }) =>
    submitted === survey.id
      ? null
      : readOnlyIssue(
          "id",
          "Field 'id' is read-only and must match the survey being patched; omit it or echo the value returned by GET",
          submitted
        ),
  workspaceId: (submitted, { survey }) =>
    submitted === survey.workspaceId
      ? null
      : readOnlyIssue(
          "workspaceId",
          "Field 'workspaceId' is read-only; a survey cannot be moved to another workspace",
          submitted
        ),
  type: (submitted, { survey }) =>
    submitted === survey.type
      ? null
      : readOnlyIssue(
          "type",
          "Field 'type' is immutable after creation; create a new survey to change between link and app",
          submitted
        ),
  createdAt: (submitted, { survey }) =>
    sameInstant(submitted, survey.createdAt)
      ? null
      : readOnlyIssue(
          "createdAt",
          "Field 'createdAt' is server-owned and cannot be changed; omit it or echo the value returned by GET",
          submitted
        ),
  archivedAt: (submitted, { survey }) =>
    sameInstant(submitted, survey.archivedAt ?? null)
      ? null
      : readOnlyIssue(
          "archivedAt",
          "Field 'archivedAt' is server-owned; use the archive and restore endpoints to change it",
          submitted
        ),
  defaultLanguage: (submitted, { storedDocument }) =>
    typeof submitted === "string" && submitted.toLowerCase() === storedDocument.defaultLanguage.toLowerCase()
      ? null
      : {
          ...readOnlyIssue(
            "defaultLanguage",
            "Field 'defaultLanguage' cannot be changed through PATCH; the default language is the languages[] entry with default: true and is fixed for the survey",
            submitted
          ),
          referenceType: "language",
        },
};

/**
 * The precondition, or `null` when the value is not the ISO 8601 date-time GET returns. The same shape
 * the block endpoints require, so both surfaces reject the same input — `new Date()` would read `"1"` as
 * the year 2001 and an offset-less string in the server's own time zone.
 */
function parseExpectedUpdatedAt(submitted: unknown): { expectedUpdatedAt: Date } | null {
  const parsed = ZV3ExpectedUpdatedAt.safeParse(submitted);
  return parsed.success ? { expectedUpdatedAt: new Date(parsed.data) } : null;
}

function splitReadOnlyPatchFields(
  survey: TInternalSurvey,
  storedDocument: TV3SurveyDocument,
  input: unknown
): TReadOnlySplit {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { issues: [], rest: {} };
  }

  const body = { ...(input as Record<string, unknown>) };
  const issues: InvalidParam[] = [];
  const ctx: TReadOnlyCheckContext = { survey, storedDocument };
  let precondition: { expectedUpdatedAt: Date } | undefined;

  for (const key of READ_ONLY_PATCH_KEYS) {
    if (!(key in body)) continue;
    const submitted = body[key];
    delete body[key];

    if (key === "updatedAt") {
      // Not compared: this is the optimistic-concurrency precondition, enforced at the write.
      const parsed = parseExpectedUpdatedAt(submitted);
      if (parsed) {
        precondition = parsed;
      } else {
        issues.push(
          readOnlyIssue(
            "updatedAt",
            "Field 'updatedAt' must be the ISO 8601 date-time returned by GET; it acts as an optimistic-concurrency precondition",
            submitted
          )
        );
      }
      continue;
    }

    const issue = READ_ONLY_FIELD_CHECKS[key](submitted, ctx);
    if (issue) {
      issues.push(issue);
    }
  }

  return { issues, rest: body, precondition };
}

/**
 * `languages[].alias` is emitted by GET but belongs to the workspace language, not the survey, so the
 * survey patch schema rejects it. Strip it so a round-tripped body validates; a changed value is a
 * read-only violation like the rest.
 */
function splitLanguageAliases(
  survey: TInternalSurvey,
  body: Record<string, unknown>
): { issues: InvalidParam[]; rest: Record<string, unknown> } {
  const languages = body.languages;
  if (!Array.isArray(languages)) {
    return { issues: [], rest: body };
  }

  const storedAliasByCode = new Map(
    getV3SurveyLanguages(survey, DEFAULT_V3_SURVEY_LANGUAGE).map((language) => [
      language.code.toLowerCase(),
      language.alias ?? null,
    ])
  );
  const issues: InvalidParam[] = [];

  const stripped = languages.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null || !("alias" in entry)) {
      return entry;
    }

    const { alias, ...rest } = entry as Record<string, unknown>;
    const code = typeof rest.code === "string" ? rest.code.toLowerCase() : "";
    const stored = storedAliasByCode.get(code) ?? null;
    const submitted = alias === undefined || alias === "" ? null : alias;

    if (submitted !== stored) {
      issues.push(
        readOnlyIssue(
          `languages.${index}.alias`,
          "Field 'alias' is read-only; language aliases are configured on the workspace language",
          alias
        )
      );
    }

    return rest;
  });

  return { issues, rest: { ...body, languages: stripped } };
}

/**
 * ENG-6930: a document carrying `embeddedFields` takes its legacy `variables` / `hiddenFields` from
 * them, so everything after this reads the fields the survey will have. `sent` says which legacy keys
 * the request itself carried; only those are held to agreeing with `embeddedFields`.
 */
function settleDocumentEmbeddedFields<TDocument extends Partial<TV3SurveyDocument>>(
  document: TDocument,
  sent: { variables: boolean; hiddenFields: boolean }
): { ok: true; document: TDocument } | TV3SurveyPrepareFailure {
  if (document.embeddedFields === undefined) {
    return { ok: true, document };
  }

  const settled = settleV3EmbeddedFieldFormats(document.embeddedFields, {
    ...(sent.variables ? { variables: document.variables } : {}),
    ...(sent.hiddenFields ? { hiddenFields: document.hiddenFields } : {}),
  });
  if (!settled.ok) {
    return invalidPreparation(settled.invalidParams, "embeddedFields");
  }

  return {
    ok: true,
    document: {
      ...document,
      embeddedFields: settled.embeddedFields,
      variables: settled.variables,
      hiddenFields: settled.hiddenFields,
    },
  };
}

export function prepareV3SurveyCreate<TDocument extends TV3CreateSurveyBody>(
  input: TDocument
): TV3SurveyPrepareResult<TDocument> {
  // A create body has the legacy keys whether or not they were sent (they default to empty), so an
  // empty one counts as not sent: there is nothing in it that could disagree with `embeddedFields`.
  const settled = settleDocumentEmbeddedFields(input, {
    variables: input.variables.length > 0,
    hiddenFields: (input.hiddenFields.fieldIds?.length ?? 0) > 0,
  });
  if (!settled.ok) {
    return settled;
  }
  const document = settled.document;

  const sizeIssue = getV3SurveyDocumentSizeIssue(document);
  if (sizeIssue) return invalidPreparation([sizeIssue]);

  // `skip`, not `enforce`, and deliberately so. Turning the ordering rule on here would reject create
  // payloads that succeeded yesterday — a breaking change to a public endpoint, which by the ENG-1652
  // convention needs an info.version bump, a release note and the breaking-change label. That rollout
  // does not belong in a PR about block editing. Note the logic-condition and requireAnswer rules are
  // already enforced on create by surveyRefinement (ZSurveyCreateInput), so the only rule missing here
  // is recall precedence, and a survey created with one stays exactly as patchable as it is today.
  return validPreparation(document, { mode: "skip" });
}

export function prepareV3SurveyCreateInput(input: unknown): TV3SurveyPrepareResult<TV3CreateSurveyBody> {
  const parsed = ZV3CreateSurveyBody.safeParse(input);

  if (!parsed.success) {
    return invalidPreparation(formatV3ZodInvalidParams(parsed.error, "data"));
  }

  return prepareV3SurveyCreate(parsed.data);
}

/**
 * ENG-3282: `visibility`, `owner` and `access` are per-request, server-derived fields GET emits.
 * Visibility changes only through `POST …/visibility` (contract §2), so a PATCH may carry them only as
 * the exact values this caller's GET returned — the ENG-3069 round trip — and they are dropped. Any
 * other value is left in place for the strict patch schema to refuse as `unsupported_field`.
 */
const VISIBILITY_ECHO_KEYS = ["visibility", "owner", "access"] as const;

export type TV3SurveyReportedVisibility = Readonly<Record<(typeof VISIBILITY_ECHO_KEYS)[number], unknown>>;

function dropEchoedVisibilityFields(input: unknown, reported?: TV3SurveyReportedVisibility): unknown {
  if (!reported || typeof input !== "object" || input === null || Array.isArray(input)) return input;

  const body = { ...(input as Record<string, unknown>) };
  for (const key of VISIBILITY_ECHO_KEYS) {
    if (key in body && JSON.stringify(body[key]) === JSON.stringify(reported[key])) delete body[key];
  }
  return body;
}

/**
 * What the merged document itself breaks, before the lock and ordering checks: its size when the patch
 * sends content (ENG-7264), then element ids the patch changed.
 */
function getPatchedDocumentIssues(
  current: TV3SurveyDocument,
  patched: TV3SurveyDocument,
  patch: Readonly<Record<string, unknown>>
): InvalidParam[] {
  const sizeIssue = sendsSurveyContent(patch) ? getV3SurveyDocumentSizeIssue(patched, current) : null;
  return sizeIssue ? [sizeIssue] : getImmutableElementIdIssues(current, patched);
}

export function prepareV3SurveyPatchInput(
  survey: TInternalSurvey,
  rawInput: unknown,
  options: Readonly<{
    reportedVisibility?: TV3SurveyReportedVisibility;
    /** Whether the survey has responses: they lock the order of its date questions (ENG-3944). */
    hasResponses?: boolean;
  }> = {}
): TV3SurveyPrepareResult<TV3SurveyDocument> {
  const input = dropEchoedVisibilityFields(rawInput, options.reportedVisibility);
  const allowedLanguageCodes = getV3SurveyPatchAllowedLanguageCodes(survey);
  const currentDocument = parseStoredV3SurveyDocument(survey, allowedLanguageCodes);

  if (!currentDocument.ok) {
    return currentDocument;
  }

  const readOnly = splitReadOnlyPatchFields(survey, currentDocument.document, input);
  const aliases = splitLanguageAliases(survey, readOnly.rest);
  const readOnlyIssues = [...readOnly.issues, ...aliases.issues];
  if (readOnlyIssues.length > 0) {
    return invalidPreparation(readOnlyIssues);
  }

  const filled = fillPatchedBlocks(aliases.rest, currentDocument.document);
  if (!filled.ok) {
    return invalidPreparation(filled.invalidParams);
  }

  const parsedPatch = createZV3PatchSurveyBodySchema(
    currentDocument.document.defaultLanguage,
    { allowedLanguageCodes },
    survey.type
  ).safeParse(filled.input);

  if (!parsedPatch.success) {
    return invalidPreparation(formatV3ZodInvalidParams(parsedPatch.error, "data"));
  }

  // The patch alone decides which legacy keys were sent: the merge below fills the rest from the
  // stored survey, which says nothing about whether this request agrees with itself.
  const { brandKitId, unlockedOptionTexts, ...patchBody } = parsedPatch.data;
  const settledPatch = settleDocumentEmbeddedFields(patchBody, {
    variables: patchBody.variables !== undefined,
    hiddenFields: patchBody.hiddenFields !== undefined,
  });
  if (!settledPatch.ok) {
    return settledPatch;
  }

  const patchedDocument = mergeV3SurveyPatch(currentDocument.document, settledPatch.document);
  const mergeIssues = getPatchedDocumentIssues(currentDocument.document, patchedDocument, patchBody);
  if (mergeIssues.length > 0) {
    return invalidPreparation(mergeIssues);
  }

  const publishedLockIssues = getPublishedLockIssues(
    { ...currentDocument.document, highestQuestionNumber: survey.highestQuestionNumber },
    patchedDocument,
    unlockedOptionTexts,
    allowedLanguageCodes,
    { hasResponses: options.hasResponses }
  );
  if (publishedLockIssues.length > 0) {
    return invalidPreparation(publishedLockIssues);
  }

  // `introduced`: only ordering violations this request newly creates are rejected. Enforcing the
  // whole rule here would brick every survey that already contains one — the ENG-3070 failure again.
  // This is the whole patch family, plain PATCH included: a whole-array PATCH that newly adds a forward
  // recall is refused exactly as a reorder is, and the PATCH 422 contract lists `misordered_reference`.
  // (v3 is not publicly released, so this tightening ships without a version bump; create stays on
  // `skip` as `prepareV3SurveyCreate` explains.)
  // ENG-6935: a patch without `embeddedFields` is checked against the stored typed rows, so a computed
  // date, which the legacy `variables` cannot carry, is still declared.
  const validationOptions: TV3SurveyDocumentValidationOptions = {
    storedEmbeddedFields: toV3SurveyEmbeddedFields(survey.embeddedFields ?? []),
  };
  const validation = validateV3SurveyDocument(
    patchedDocument,
    { mode: "introduced", baseline: currentDocument.document },
    validationOptions
  );

  if (!validation.valid) {
    // ENG-3975: issues the stored survey already had, at values this patch leaves untouched, are not the
    // request's to fix. Refusing them blocked every edit to such a survey — a rename from the survey
    // list included — while the merge writes those values back exactly as stored. One introduced issue
    // makes the whole response the caller's, since a partial repair still leaves them responsible.
    if (
      getIntroducedIssues(
        validation.invalidParams,
        currentDocument.document,
        patchedDocument,
        validationOptions
      ).length > 0
    ) {
      return invalidPreparation(validation.invalidParams);
    }

    // Publishing is the exception: the editor runs the full check before a draft goes live and saves
    // drafts leniently, so moving a draft out of `draft` still requires a survey that passes. Reported
    // as `stored_survey_invalid`, because every issue is the stored survey's.
    if (currentDocument.document.status === "draft" && patchedDocument.status !== "draft") {
      return invalidPreparation(validation.invalidParams, "storedSurvey");
    }
  }

  return {
    ok: true,
    document: patchedDocument,
    validation: { valid: true, invalidParams: [] },
    languageRequests: deriveV3SurveyLanguageRequests(patchedDocument),
    ...(readOnly.precondition ? { precondition: readOnly.precondition } : {}),
    ...(brandKitId ? { brandKitId } : {}),
  };
}
