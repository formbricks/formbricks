import {
  RESERVED_FIELD_CATALOG,
  type TLinkedEmbeddedField,
  getSurveyEmbeddedFields,
} from "@formbricks/types/embedded-data-resolver";
import { type TI18nString } from "@formbricks/types/i18n";
import { TResponseData, TResponseDataValue, TResponseVariables } from "@formbricks/types/responses";
import { formatFieldNameToTitleCase } from "@formbricks/types/safe-identifier";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { type TSurveyDateFormatMap, formatStoredDateForDisplay } from "./date-display";

export interface fallbacks {
  [id: string]: string;
}

// Extracts the ID of recall question from a string containing the "recall" pattern.
export const extractId = (text: string): string | null => {
  const pattern = /#recall:([A-Za-z0-9_-]+)/;
  const match = text.match(pattern);
  if (match && match[1]) {
    return match[1];
  } else {
    return null;
  }
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// If there are multiple recall infos in a string extracts all recall question IDs from that string and construct an array out of it.
// Deliberately lax — it matches an id with no `/fallback:…#` tail, so a half-typed or half-deleted
// token still names the element it points at. Callers that need the id of a token the rest of the
// codebase will actually render want `extractCompleteRecallIds` instead.
export const extractIds = (text: string): string[] => {
  const pattern = /#recall:([A-Za-z0-9_-]+)/g;
  const matches = Array.from(text.matchAll(pattern));
  return matches.map((match) => match[1]).filter((id) => id !== null);
};

/**
 * The ids of the *complete* `#recall:<id>/fallback:<x>#` tokens in a text — the same shape
 * `extractRecallInfo` matches, so what this returns is exactly what `recallToHeadline` will turn
 * into an `@Label`.
 *
 * ENG-2931: `getRecallItems` used to be built on the lax `extractIds`, so a token the operator had
 * broken by one keystroke (deleting the closing `#`) still produced a recall item whose `@Label`
 * `recallToHeadline` had left as raw text. `RecallWrapper` then had an item it could never find in
 * the rendered text and re-entered its own effect without bound.
 */
export const extractCompleteRecallIds = (text: string): string[] => {
  const pattern = /#recall:([A-Za-z0-9_-]+)\/fallback:[^#]*#/g;
  return Array.from(text.matchAll(pattern), (match) => match[1]);
};

/**
 * Replaces each complete recall token in `text` with what `replacer` returns for it, in one
 * left-to-right pass. The returned text is never scanned again, so the cost is linear in the input and
 * the output, an inserted label that holds a token reads as it is, and an incomplete token cannot keep
 * the pass going (ENG-7858). A replacer function, so `$` patterns in the returned text are literal.
 */
const COMPLETE_RECALL_TOKEN_SOURCE = "#recall:([A-Za-z0-9_-]+)/fallback:([^#]*)#";

export const replaceRecallTokens = (
  text: string,
  replacer: (id: string, token: string) => string
): string => {
  if (!text.includes("#recall:")) return text;
  return text.replace(new RegExp(COMPLETE_RECALL_TOKEN_SOURCE, "g"), (token, id: string) =>
    replacer(id, token)
  );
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

// Extracts the complete recall information (ID and fallback) from a headline string.
export const extractRecallInfo = (headline: string, id?: string): string | null => {
  const idPattern = id ? escapeRegExp(id) : "[A-Za-z0-9_-]+";
  const pattern = new RegExp(`#recall:(${idPattern})\\/fallback:([^#]*)#`);
  const match = headline.match(pattern);
  return match ? match[0] : null;
};

// Finds the recall information by a specific recall question ID within a text.
export const findRecallInfoById = (text: string, id: string): string | null => {
  const pattern = new RegExp(`#recall:${escapeRegExp(id)}\\/fallback:([^#]*)#`, "g");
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
  embeddedFields: TLinkedEmbeddedField[]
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

  const computedField = findEmbeddedField(embeddedFields, recallItemId, "computed");
  if (computedField) return computedField.field.name;

  // Reserved is checked LAST, which is the grandfather rule in label form: a survey that declares its
  // own `country` has already returned above, so the token keeps showing the declared field's name.
  const reservedEntry = RESERVED_FIELD_CATALOG.find((entry) => entry.name === recallItemId);
  if (reservedEntry) return formatFieldNameToTitleCase(reservedEntry.name);
};

export const getRecallItemLabel = <T extends TSurvey>(
  recallItemId: string,
  survey: T,
  languageCode: string
): string | undefined =>
  resolveRecallItemLabel(
    recallItemId,
    getElementsFromBlocks(survey.blocks),
    languageCode,
    getSurveyEmbeddedFields(survey)
  );

// Converts recall information in a headline to a corresponding recall question headline, with or without a slash.
export const recallToHeadline = <T extends TSurvey>(
  headline: TI18nString,
  survey: T,
  withSlash: boolean,
  languageCode: string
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
        resolveRecallItemLabel(recallItemId, elements, languageCode, embeddedFields) || recallItemId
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
export const checkForEmptyFallBackValue = (survey: TSurvey, language: string): TSurveyElement | null => {
  const doesTextHaveRecall = (text: string) => {
    const recalls = text.match(/#recall:[^ ]+/g);
    return recalls?.some((recall) => !extractFallbackValue(recall));
  };

  const questions = getElementsFromBlocks(survey.blocks);
  for (const question of questions) {
    if (
      doesTextHaveRecall(getLocalizedValue(question.headline, language)) ||
      (question.subheader && doesTextHaveRecall(getLocalizedValue(question.subheader, language)))
    ) {
      return question;
    }
  }
  return null;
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
export const getRecallItems = (text: string, survey: TSurvey, languageCode: string): TSurveyRecallItem[] => {
  if (!text.includes("#recall:")) return [];

  // Complete tokens only, so this agrees with `recallToHeadline`/`getFallbackValues` about what a
  // recall tag is (ENG-2931).
  const ids = extractCompleteRecallIds(text);
  // Both lists are resolved once for the whole text, not once per token.
  const embeddedFields = getSurveyEmbeddedFields(survey);
  const elements = getElementsFromBlocks(survey.blocks);
  let recallItems: TSurveyRecallItem[] = [];
  ids.forEach((recallItemId) => {
    const isHiddenField = findEmbeddedField(embeddedFields, recallItemId, "ingested");
    const isSurveyQuestion = elements.some((question) => question.id === recallItemId);
    const isVariable = findEmbeddedField(embeddedFields, recallItemId, "computed");

    const recallItemLabel = resolveRecallItemLabel(recallItemId, elements, languageCode, embeddedFields);

    const getRecallItemType = () => {
      if (isHiddenField) return "hiddenField";
      if (isSurveyQuestion) return "element";
      if (isVariable) return "variable";
      // Same precedence as the label lookup, and load-bearing for the same reason: without this arm
      // `getRecallItems` drops the id it could not type, and the editor renders the raw
      // `#recall:country/fallback:x#` token as literal text instead of a chip.
      if (RESERVED_FIELD_CATALOG.some((entry) => entry.name === recallItemId)) return "reserved";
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
  const pattern = /#recall:([A-Za-z0-9_-]+)\/fallback:([^#]*)#/g;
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

  recallItems.forEach((recallItem) => {
    const recallInfo = `#recall:${recallItem.id}/fallback:${fallbacks[recallItem.id]}#`;
    text = text?.replace(`@${recallItem.label}`, recallInfo);
  });
  return text;
};

/** The trailing `\#` a slash-wrapped recall tag ends with. */
const RECALL_SLASH_SUFFIX = String.raw`\#`;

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

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Encodes a string so it renders as literal text in HTML, in element content or a quoted attribute.
 *
 * Encoding, not sanitizing: `sanitize-html` and DOMPurify parse markup and *remove* what isn't allowed,
 * which is the wrong tool here — a respondent who answers `<b>bold</b>` should see that text in the
 * email, not have it silently dropped. Escaping is also what makes the value inert regardless of where
 * the surrounding template puts it.
 *
 * Single pass over the five characters rather than chained `replaceAll`s, so `&` cannot be
 * double-encoded if someone reorders the entries — with sequential replacements, moving the `&` rule
 * after the others turns `<` into `&amp;lt;`.
 */
const escapeHtml = (value: string): string => value.replaceAll(/[&<>"']/g, (char) => HTML_ENTITIES[char]);

/**
 * The most characters one `parseRecallInfo` call inserts, counted after escaping (ENG-7940). One long
 * answer recalled many times otherwise builds a string of GBs in the web process.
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

/** What is left of {@link RECALL_MAX_INSERTED_LENGTH} in one `parseRecallInfo` call. */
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

/** The value a recall id names: a variable first, then an answer formatted for display. */
const getRecalledValue = (
  recallItemId: string,
  responseData: TResponseData | undefined,
  variables: TResponseVariables | undefined,
  locale: string,
  dateFormats: TSurveyDateFormatMap | undefined
): TResponseDataValue | undefined => {
  // First check if it matches a variable
  if (variables && Object.keys(variables).includes(recallItemId)) {
    return variables[recallItemId];
  }
  // Then check if it matches response data
  if (responseData && Object.keys(responseData).includes(recallItemId)) {
    const value = responseData[recallItemId];
    // Apply formatting for special value types
    if (typeof value === "string") {
      return formatStoredDateForDisplay(value, dateFormats?.[recallItemId], locale) || value;
    }
    if (Array.isArray(value)) {
      return value.filter((item) => item).join(", ");
    }
    return value;
  }
  return undefined;
};

/**
 * The value a token inserts, through the budget. A value recalled by several tokens is stringified and
 * escaped once; once a value was cut, a token is the marker without its value being read.
 */
const createRecallInserter = (escapeValues: boolean, withSlash: boolean) => {
  const budget = createRecallBudget(escapeValues);
  const substitutedById = new Map<string, string>();
  const wrap = (value: string) => (withSlash ? `#/${value}${RECALL_SLASH_SUFFIX}` : value);
  return (recallItemId: string, fallback: string, lookUp: () => TResponseDataValue | undefined): string => {
    if (budget.isCut()) return wrap(RECALL_TRUNCATION_MARKER);
    let substitutedValue = substitutedById.get(recallItemId);
    if (substitutedValue === undefined) {
      const recalledValue = lookUp();
      const found = recalledValue !== undefined && recalledValue !== null && recalledValue !== "";
      // If no value was found, use the fallback
      const value = found ? recalledValue : fallback;
      // Stringify unconditionally, escape only when asked: a record answer (matrix, address) would
      // otherwise render as "[object Object]".
      const stringifiedValue = stringifyRecallValue(value);
      // Escaping never shrinks text, so a value longer than what is left is cut before it is escaped.
      const boundedValue = budget.bound(stringifiedValue);
      substitutedValue = escapeValues ? escapeHtml(boundedValue) : boundedValue;
      // A fallback belongs to its token, and a cut value to the budget left at that point: neither is reused.
      if (found && boundedValue === stringifiedValue) substitutedById.set(recallItemId, substitutedValue);
    }
    return wrap(budget.fit(substitutedValue));
  };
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
) => {
  if (!text.includes("#recall:")) return text;

  const pattern = new RegExp("#recall:([A-Za-z0-9_-]+)/fallback:([^#]*)#", "g");
  const insert = createRecallInserter(escapeValues, withSlash);

  // One pass over the tokens the text was written with: an answer is inserted as data and never read
  // as a token, so an answer that holds one cannot recall anything or keep the pass going (ENG-7933).
  return text.replace(pattern, (_token, recallItemId: string, fallback: string) =>
    insert(recallItemId, fallback.replaceAll("nbsp", " "), () =>
      getRecalledValue(recallItemId, responseData, variables, locale, dateFormats)
    )
  );
};

export const getTextContentWithRecallTruncated = (text: string, maxLength: number = 25): string => {
  const cleanText = getTextContent(text).replaceAll(/\s+/g, " ").trim();

  if (cleanText.length <= maxLength) {
    return replaceRecallInfoWithUnderline(cleanText);
  }

  const recalledCleanText = replaceRecallInfoWithUnderline(cleanText);

  const start = recalledCleanText.slice(0, 10);
  const end = recalledCleanText.slice(-10);

  return `${start}...${end}`;
};
