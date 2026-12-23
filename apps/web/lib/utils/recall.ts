import {
  RESERVED_FIELD_CATALOG,
  type TLinkedEmbeddedField,
  getSurveyEmbeddedFields,
} from "@formbricks/types/embedded-data-resolver";
import { type TI18nString } from "@formbricks/types/i18n";
import { TResponseData, TResponseDataValue, TResponseVariables } from "@formbricks/types/responses";
import { formatFieldNameToTitleCase } from "@formbricks/types/safe-identifier";
import {
  TSurveyElement,
  TSurveyElementTypeEnum,
  type TSurveyFormField,
} from "@formbricks/types/surveys/elements";
import { getAnswerByFormFieldPath, parseFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { escapeHtml } from "@/lib/utils/escape-html";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { type TSurveyDateFormatMap, formatStoredDateForDisplay } from "./date-display";
import { splitRecallLabels } from "./recall-labels";

type TReservedFieldLabeler = (name: string) => string;

export interface fallbacks {
  [id: string]: string;
}

/**
 * A recall id: a survey element / Embedded Data id, a form field path (`<element id>.<field id>`, ADR
 * 0107), or a workflow Variable path (ADR 0045) — `payload.…`, `steps.…`, `response.…` or `schedule.…`,
 * dot-separated. Only those four prefixes take more than one dot. Mirrors `WORKFLOW_VARIABLE_PATH_PATTERN_SOURCE` in
 * `@formbricks/workflows`, kept local so survey bundles don't pull in the workflows package.
 */
const RECALL_ID_SOURCE = String.raw`(?:payload|steps|response|schedule)(?:\.[A-Za-z0-9_-]+)+|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?`;

/**
 * The source of a complete `#recall:<id>/fallback:<x>#` token, the one shape every complete-token match
 * in this file uses. By default any id; pass an escaped id to match one. Captures the id (group 1) and
 * the fallback (group 2), or nothing with `capture: false`, for `split`.
 */
const recallTokenSource = ({ id = RECALL_ID_SOURCE, capture = true } = {}): string =>
  capture ? `#recall:(${id})/fallback:([^#]*)#` : `#recall:(?:${id})/fallback:[^#]*#`;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// If there are multiple recall infos in a string extracts all recall question IDs from that string and construct an array out of it.
// Deliberately lax — it matches an id with no `/fallback:…#` tail, so a half-typed or half-deleted
// token still names the element it points at. Callers that need the id of a token the rest of the
// codebase will actually render want `extractCompleteRecallIds` instead.
export const extractIds = (text: string): string[] => {
  const pattern = new RegExp(`#recall:(${RECALL_ID_SOURCE})`, "g");
  const matches = Array.from(text.matchAll(pattern));
  return matches.map((match) => match[1]).filter((id) => id !== null);
};

/**
 * The ids of the *complete* `#recall:<id>/fallback:<x>#` tokens in a text — the shape
 * `recallTokenSource` builds and `recallToHeadline` renders, so what this returns is exactly what
 * `recallToHeadline` turns into an `@Label`.
 *
 * ENG-2931: `getRecallItems` used to be built on the lax `extractIds`, so a token the operator had
 * broken by one keystroke (deleting the closing `#`) still produced a recall item whose `@Label`
 * `recallToHeadline` had left as raw text. `RecallWrapper` then had an item it could never find in
 * the rendered text and re-entered its own effect without bound.
 */
export const extractCompleteRecallIds = (text: string): string[] => {
  const pattern = new RegExp(recallTokenSource(), "g");
  return Array.from(text.matchAll(pattern), (match) => match[1]);
};

/**
 * A fresh global pattern for complete `#recall:<id>/fallback:<x>#` tokens, workflow Variable paths
 * included, with no capture groups so `split` returns only the text between tokens. Fresh because a
 * global regex carries `lastIndex` between calls.
 */
export const createRecallTokenPattern = (): RegExp => new RegExp(recallTokenSource({ capture: false }), "g");

/**
 * Replaces each complete recall token in `text` with what `replacer` returns for it, in one
 * left-to-right pass. The returned text is never scanned again, so the cost is linear in the input and
 * the output, and an inserted label that holds a token, or completes one with the text after it, reads
 * as it is. Incomplete tokens are left as typed (ENG-7858). A replacer function, so `$` patterns in
 * the returned text are inserted literally.
 *
 * `replacer` gets the token's id, its fallback and the token as written, so a caller that needs the
 * fallback reads it here instead of parsing the token a second time.
 */
export const replaceRecallTokens = (
  text: string,
  replacer: (id: string, fallback: string, token: string) => string
): string => {
  if (!text.includes("#recall:")) return text;
  const pattern = new RegExp(recallTokenSource(), "g");
  return text.replace(pattern, (token, id: string, fallback: string) => replacer(id, fallback, token));
};

// Extracts the fallback value from a string containing the "fallback" pattern.
// An index scan, not `/fallback:([^#]*)#/`: that pattern is O(N^2) on a long run of `fallback:`
// with no `#` after it, because the engine rescans to the end from every occurrence. Identical
// result — `[^#]*` cannot cross a `#`, so the regex ends at the first `#` after the FIRST
// `fallback:`, and if none follows that one none follows a later one either.
const FALLBACK_MARKER = "fallback:";

export const extractFallbackValue = (text: string): string => {
  const markerStart = text.indexOf(FALLBACK_MARKER);
  if (markerStart === -1) return "";

  const valueStart = markerStart + FALLBACK_MARKER.length;
  const valueEnd = text.indexOf("#", valueStart);
  return valueEnd === -1 ? "" : text.slice(valueStart, valueEnd);
};

// Finds the recall information by a specific recall question ID within a text.
export const findRecallInfoById = (text: string, id: string): string | null => {
  const pattern = new RegExp(recallTokenSource({ id: escapeRegExp(id) }), "g");
  const match = text.match(pattern);
  return match ? match[0] : null;
};

/**
 * A recall token addresses an Embedded Data field by its storage key. ENG-1837 resolves what that
 * key means through the resolver rather than reading `hiddenFields.fieldIds` / `variables` directly;
 * `source` is what used to be the array a key was found in.
 *
 * `getSurveyEmbeddedFields`, the one read every other reader makes. A token's label is authoring
 * syntax — the recall picker writes `@label` into the text and these functions read it back
 * (`headlineToRecall` matches on the label), so both sides must see the same instant's definitions.
 * Until ENG-2628 that forced a derive here, because the editor's working copy carried rows one save
 * behind its cards; now the cards edit the rows, so the picker and this resolver read the same list
 * in the editor exactly as they already did for a saved survey.
 */
const findEmbeddedField = (
  embeddedFields: TLinkedEmbeddedField[],
  storageKey: string,
  source: "computed" | "ingested"
): TLinkedEmbeddedField | undefined =>
  embeddedFields.find(({ field, link }) => link.storageKey === storageKey && field.source === source);

/** The form field a recall id names by its path, or undefined when it names none of these elements'. */
const findFormField = (elements: TSurveyElement[], recallItemId: string): TSurveyFormField | undefined => {
  const path = parseFormFieldPath(recallItemId);
  if (!path) return undefined;
  const element = elements.find(({ id }) => id === path.elementId);
  return element?.type === TSurveyElementTypeEnum.FormFields
    ? element.fields.find(({ id }) => id === path.fieldId)
    : undefined;
};

/**
 * Takes the already-resolved element list and field list rather than a survey, so callers that label
 * several tokens — a headline with nested recalls, a whole text — flatten the blocks and resolve the
 * definitions once instead of once per token. Both are non-trivial (the field lookup re-derives the
 * whole list from the declarations, and flattening walks every block), and these run on every editor
 * render.
 */
const resolveRecallItemLabel = (
  recallItemId: string,
  elements: TSurveyElement[],
  languageCode: string,
  embeddedFields: TLinkedEmbeddedField[],
  labelField: TReservedFieldLabeler
): string | undefined => {
  // Precedence is load-bearing and unchanged: ingested first, then elements, then computed — so a
  // storage key that also matches an element id keeps resolving the way it does today.
  const ingestedField = findEmbeddedField(embeddedFields, recallItemId, "ingested");
  if (ingestedField) return ingestedField.field.name;

  const surveyQuestion = elements.find((question) => question.id === recallItemId);
  if (surveyQuestion) {
    const headline = getLocalizedValue(surveyQuestion.headline, languageCode);
    // Strip HTML tags to prevent raw HTML from showing in nested recalls
    return headline ? getTextContent(headline) : headline;
  }

  const formField = findFormField(elements, recallItemId);
  if (formField) return getTextContent(getLocalizedValue(formField.label, languageCode));

  const computedField = findEmbeddedField(embeddedFields, recallItemId, "computed");
  if (computedField) return computedField.field.name;

  // Reserved is checked LAST, which is the grandfather rule in label form: a survey that declares its
  // own `country` has already returned above, so the token keeps showing the declared field's name.
  const reservedEntry = RESERVED_FIELD_CATALOG.find((entry) => entry.name === recallItemId);
  return reservedEntry ? labelField(reservedEntry.name) : undefined;
};

export const getRecallItemLabel = (
  recallItemId: string,
  survey: TSurvey,
  languageCode: string,
  labelField: TReservedFieldLabeler
): string | undefined =>
  resolveRecallItemLabel(
    recallItemId,
    getElementsFromBlocks(survey.blocks),
    languageCode,
    getSurveyEmbeddedFields(survey),
    labelField
  );

// Converts recall information in a headline to a corresponding recall question headline, with or without a slash.
export const recallToHeadline = (
  headline: TI18nString,
  survey: TSurvey,
  withSlash: boolean,
  languageCode: string,
  labelField: TReservedFieldLabeler = formatFieldNameToTitleCase
): TI18nString => {
  const newHeadline = structuredClone(headline);
  const localizedHeadline = newHeadline[languageCode];

  if (!localizedHeadline?.includes("#recall:")) return headline;

  const embeddedFields = getSurveyEmbeddedFields(survey);
  const elements = getElementsFromBlocks(survey.blocks);

  // One label per id: a headline that recalls the same item several times resolves it, and strips its
  // HTML, once.
  const labels = new Map<string, string>();
  const labelOf = (recallItemId: string): string => {
    let label = labels.get(recallItemId);
    if (label === undefined) {
      // A recall inside the recalled headline reads `___`.
      label = replaceRecallInfoWithUnderline(
        // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty label falls back to the recall id
        resolveRecallItemLabel(recallItemId, elements, languageCode, embeddedFields, labelField) ||
          recallItemId
      );
      labels.set(recallItemId, label);
    }
    return label;
  };

  newHeadline[languageCode] = replaceRecallTokens(localizedHeadline, (recallItemId) =>
    withSlash ? `/${labelOf(recallItemId)}\\` : `@${labelOf(recallItemId)}`
  );
  return newHeadline;
};

// Replaces recall information in a survey question's headline with an ___.
export const replaceRecallInfoWithUnderline = (label: string): string =>
  replaceRecallTokens(label, () => "___");

// Checks for survey questions with a "recall" pattern but no fallback value.
export const getElementsWithEmptyFallbackValue = (survey: TSurvey, language: string): TSurveyElement[] => {
  const doesTextHaveRecall = (text: string) => {
    const recalls = text.match(/#recall:[^ ]+/g);
    return recalls?.some((recall) => !extractFallbackValue(recall));
  };

  return getElementsFromBlocks(survey.blocks).filter(
    (question) =>
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a headline without recall still checks the subheader
      doesTextHaveRecall(getLocalizedValue(question.headline, language)) ||
      (question.subheader && doesTextHaveRecall(getLocalizedValue(question.subheader, language)))
  );
};

// Processes each question in a survey to ensure headlines are formatted correctly for recall and return the modified survey.
export const replaceHeadlineRecall = <T extends TSurvey>(survey: T, language: string): T => {
  const modifiedSurvey = structuredClone(survey);
  const questions = getElementsFromBlocks(modifiedSurvey.blocks);
  questions.forEach((question) => {
    question.headline = recallToHeadline(question.headline, modifiedSurvey, false, language);
  });
  return modifiedSurvey;
};

// Retrieves an array of survey questions referenced in a text containing recall information.
export const getRecallItems = (
  text: string,
  survey: TSurvey,
  languageCode: string,
  labelField: TReservedFieldLabeler
): TSurveyRecallItem[] => {
  if (!text.includes("#recall:")) return [];

  // Complete tokens only, so this agrees with `recallToHeadline`/`getFallbackValues` about what a
  // recall tag is (ENG-2931).
  const ids = extractCompleteRecallIds(text);
  // Both lists are resolved once for the whole text, not once per token.
  const embeddedFields = getSurveyEmbeddedFields(survey);
  const elements = getElementsFromBlocks(survey.blocks);
  const recallItems: TSurveyRecallItem[] = [];
  ids.forEach((recallItemId) => {
    const isHiddenField = findEmbeddedField(embeddedFields, recallItemId, "ingested");
    const isSurveyQuestion =
      elements.some((question) => question.id === recallItemId) ||
      findFormField(elements, recallItemId) !== undefined;
    const isVariable = findEmbeddedField(embeddedFields, recallItemId, "computed");

    const recallItemLabel = resolveRecallItemLabel(
      recallItemId,
      elements,
      languageCode,
      embeddedFields,
      labelField
    );

    const getRecallItemType = () => {
      if (isHiddenField) return "hiddenField";
      if (isSurveyQuestion) return "element";
      if (isVariable) return "variable";
      // Same precedence as the label lookup, and load-bearing for the same reason: without this arm
      // `getRecallItems` drops the id it could not type, and the editor renders the raw
      // `#recall:country/fallback:x#` token as literal text instead of a chip.
      if (RESERVED_FIELD_CATALOG.some((entry) => entry.name === recallItemId)) return "reserved";
      return undefined;
    };

    if (recallItemLabel) {
      let recallItemLabelTemp = recallItemLabel;
      recallItemLabelTemp = replaceRecallInfoWithUnderline(recallItemLabelTemp);
      const recallItemType = getRecallItemType();
      if (recallItemType) {
        recallItems.push({
          id: recallItemId,
          label: recallItemLabelTemp,
          type: recallItemType,
        });
      }
    }
  });
  return recallItems;
};

// Constructs a fallbacks object from a text containing multiple recall and fallback patterns.
export const getFallbackValues = (text: string): fallbacks => {
  if (!text.includes("#recall:")) return {};
  const pattern = new RegExp(recallTokenSource(), "g");
  let match;
  const fallbacks: fallbacks = {};

  while ((match = pattern.exec(text)) !== null) {
    const id = match[1];
    const fallbackValue = match[2];
    fallbacks[id] = fallbackValue;
  }
  return fallbacks;
};

// Transforms headlines in a text to their corresponding recall information.
export const headlineToRecall = (
  text: string | undefined,
  recallItems: TSurveyRecallItem[],
  fallbacks: fallbacks
): string => {
  if (!text) return "";

  return splitRecallLabels(
    text,
    recallItems.map(({ label }) => label)
  )
    .map(({ value, itemIndex }) => {
      if (itemIndex === undefined) return value;
      const { id } = recallItems[itemIndex];
      return `#recall:${id}/fallback:${fallbacks[id]}#`;
    })
    .join("");
};

/** The trailing `\#` a slash-wrapped recall tag ends with. */
const RECALL_SLASH_SUFFIX = String.raw`\#`;

/**
 * Characters of recalled values one `parseRecallInfo` call inserts, counted after escaping (ENG-7940).
 * Each token inserts its whole value, and nothing else bounds how many tokens a text holds or how long an
 * answer is (the 2 MiB request body aside), so an email recalling a large answer many times took GBs to
 * build and sanitize. Far above what a headline or an email shows (Gmail clips a message at 102 KB).
 */
export const RECALL_MAX_INSERTED_LENGTH = 100_000;

/** Ends a recalled value cut short by the budget, and stands in for every value after it. */
export const RECALL_TRUNCATION_MARKER = "…";

const LONGEST_HTML_ENTITY_LENGTH = "&quot;".length;

/**
 * `value` cut to at most `maxLength` characters without splitting a surrogate pair or an HTML entity
 * (`&quot;` and the like, which escaping may have put in).
 */
const cutRecalledValue = (value: string, maxLength: number, escaped: boolean): string => {
  let cut = value.slice(0, maxLength);
  // A cut ending on the first half of a surrogate pair drops that half.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  if (!escaped) return cut;
  // Only the tail can hold a cut entity: the longest escapeHtml writes is `&quot;`.
  const entityStart = cut.lastIndexOf("&");
  if (
    entityStart !== -1 &&
    entityStart > cut.length - LONGEST_HTML_ENTITY_LENGTH &&
    !cut.includes(";", entityStart)
  ) {
    cut = cut.slice(0, entityStart);
  }
  return cut;
};

/**
 * What is left of {@link RECALL_MAX_INSERTED_LENGTH} in one `parseRecallInfo` call. The workflows package
 * budgets its own templates the same way (`createWorkflowTextBudget`); this copy stays local so survey
 * bundles don't pull in the workflows package, and so the fix backports to lines that have none.
 */
const createRecallBudget = (escaped: boolean) => {
  let remaining = RECALL_MAX_INSERTED_LENGTH;
  let cut = false;
  return {
    /** Whether a value was cut: nothing more goes in, and every later value is the marker alone. */
    isCut: (): boolean => cut,
    /** `value`, or its first characters past what is left: enough to tell, once escaped, that it is cut. */
    bound: (value: string): string => (value.length > remaining ? value.slice(0, remaining + 1) : value),
    /** `value` if it fits what is left, else as much as fits followed by the marker; spends what it inserts. */
    fit: (value: string): string => {
      if (value.length <= remaining) {
        remaining -= value.length;
        return value;
      }
      cut = true;
      const kept = cutRecalledValue(value, remaining, escaped);
      remaining = 0;
      return `${kept}${RECALL_TRUNCATION_MARKER}`;
    },
  };
};

/**
 * A response value is `string | number | string[] | Record<string, string>`. Arrays and dates are
 * already normalized above, but matrix and address answers arrive as records, which would coerce to
 * `[object Object]` if handed to `String()`.
 */
const stringifyRecallValue = (value: TResponseDataValue): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.filter(Boolean).join(", ");
  if (value) return Object.values(value).filter(Boolean).join(", ");
  return "";
};

/** A recalled answer for display: a stored date in its display format, a list joined by commas. */
const formatRecalledAnswer = (
  value: TResponseDataValue | undefined,
  dateFormat: TSurveyDateFormatMap[string] | undefined,
  locale: string
): TResponseDataValue | undefined => {
  // Apply formatting for special value types
  if (typeof value === "string") {
    const formattedDate = formatStoredDateForDisplay(value, dateFormat, locale);
    if (formattedDate) return formattedDate;
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter(Boolean).join(", ");
  }
  return value;
};

/**
 * The value a recall id names: a variable first (a true/false field, ENG-6973, reads `true` /
 * `false`), then an answer formatted for display.
 */
const getRecalledValue = (
  recallItemId: string,
  responseData: TResponseData | undefined,
  variables: TResponseVariables | undefined,
  locale: string,
  dateFormats: TSurveyDateFormatMap | undefined
): TResponseDataValue | undefined => {
  // First check if it matches a variable
  if (variables && Object.keys(variables).includes(recallItemId)) {
    const variableValue = variables[recallItemId];
    return typeof variableValue === "boolean" ? String(variableValue) : variableValue;
  }
  // Then check if it matches response data
  if (responseData && Object.keys(responseData).includes(recallItemId)) {
    return formatRecalledAnswer(responseData[recallItemId], dateFormats?.[recallItemId], locale);
  }
  // Then one field of a form's answer, as typed: a form field has no date type to format by.
  return responseData ? getAnswerByFormFieldPath(responseData, recallItemId) : undefined;
};

/** The recall pass behind `parseRecallInfo`; `truncated` says the budget cut a value. */
const renderRecall = (
  text: string,
  responseData?: TResponseData,
  variables?: TResponseVariables,
  withSlash: boolean = false,
  locale: string = "en-US",
  dateFormats?: TSurveyDateFormatMap,
  escapeValues: boolean = false
): { text: string; truncated: boolean } => {
  const budget = createRecallBudget(escapeValues);
  // A value recalled by several tokens is stringified and escaped once (ENG-7940).
  const substitutedById = new Map<string, string>();

  // One pass over the tokens the text was written with: an answer is inserted as data and never read as
  // a token, so an answer that holds one cannot recall anything or keep the pass going (ENG-7933).
  const rendered = replaceRecallTokens(text, (recallItemId, fallback) => {
    // Once a value was cut, a token is the marker without its value being read: an array or record answer
    // is joined anew on every read, which thousands of tokens would turn into a long stall.
    if (budget.isCut()) {
      return withSlash ? `#/${RECALL_TRUNCATION_MARKER}${RECALL_SLASH_SUFFIX}` : RECALL_TRUNCATION_MARKER;
    }
    let substitutedValue = substitutedById.get(recallItemId);
    if (substitutedValue === undefined) {
      const recalledValue = getRecalledValue(recallItemId, responseData, variables, locale, dateFormats);
      const found = recalledValue !== undefined && recalledValue !== null && recalledValue !== "";
      // If no value was found, use the fallback
      const value = found ? recalledValue : fallback.replaceAll("nbsp", " ");

      // Stringify unconditionally, escape only when asked. Gating the stringify on `escapeValues` left the
      // default path casting a `Record<string, string>` answer (matrix, address) straight to string, which
      // renders as "[object Object]" — the exact bug stringifyRecallValue exists to prevent, still live for
      // every caller outside the follow-up-email flow. Raised by CodeRabbit on #8681.
      const stringifiedValue = stringifyRecallValue(value);
      // Escaping never shrinks text, so a value longer than what the budget has left is cut before it is
      // escaped: escaping it whole could cost six times its length for characters that are then dropped.
      const boundedValue = budget.bound(stringifiedValue);
      substitutedValue = escapeValues ? escapeHtml(boundedValue) : boundedValue;
      // A fallback belongs to its token, and a cut value to the budget left at that point: neither is reused.
      if (found && boundedValue === stringifiedValue) substitutedById.set(recallItemId, substitutedValue);
    }

    const insertedValue = budget.fit(substitutedValue);
    return withSlash ? `#/${insertedValue}${RECALL_SLASH_SUFFIX}` : insertedValue;
  });
  return { text: rendered, truncated: budget.isCut() };
};

/**
 * @param escapeValues HTML-escape each substituted value before splicing it in. Off by default because
 * most callers render the result through React, which escapes for them — escaping here too would show
 * literal `&amp;`. Turn it on when the result goes into raw HTML, e.g. the follow-up email body.
 *
 * The recalled value is a respondent's answer, i.e. data, and must never become markup. Sanitizing the
 * *combined* string afterwards is not a substitute: a sanitizer cannot tell the survey author's
 * intended markup from markup a respondent injected, so an allowlist that legitimately permits
 * `<a href>` in an author-written body will equally pass off an anchor spliced in from an answer.
 */
export const parseRecallInfo = (
  text: string,
  responseData?: TResponseData,
  variables?: TResponseVariables,
  withSlash: boolean = false,
  locale: string = "en-US",
  dateFormats?: TSurveyDateFormatMap,
  escapeValues: boolean = false
): string => renderRecall(text, responseData, variables, withSlash, locale, dateFormats, escapeValues).text;

/**
 * `parseRecallInfo` for raw HTML (values escaped), saying whether the recall budget cut a value, so a
 * server caller can log it: the browser callers have no logger, and a cut value shows its marker.
 */
export const parseRecallInfoIntoHtml = (
  text: string,
  responseData: TResponseData | undefined,
  variables: TResponseVariables | undefined,
  locale: string
): { html: string; truncated: boolean } => {
  const { text: html, truncated } = renderRecall(
    text,
    responseData,
    variables,
    false,
    locale,
    undefined,
    true
  );
  return { html, truncated };
};

export const getTextContentWithRecallTruncated = (text: string, maxLength: number = 25): string => {
  const cleanText = getTextContent(text).replaceAll(/\s+/g, " ").trim();
  const recalledCleanText = replaceRecallInfoWithUnderline(cleanText);

  if (recalledCleanText.length <= maxLength) {
    return recalledCleanText;
  }

  const start = recalledCleanText.slice(0, 10);
  const end = recalledCleanText.slice(-10);

  return `${start}...${end}`;
};
