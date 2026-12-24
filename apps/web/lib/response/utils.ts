import { normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import { labelEmbeddedFields } from "@formbricks/types/embedded-data-label";
import {
  RESERVED_FIELD_CATALOG,
  type TEmbeddedValueResponse,
  type TReservedFieldCatalogEntry,
  dropShadowedReservedEntries,
  getComputedEmbeddedFields,
  getIngestedEmbeddedFields,
  getIngestedStorageKeys,
  getSurveyEmbeddedFields,
  listShadowingNames,
  projectReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import {
  MAX_RESPONSE_TTC,
  TResponse,
  TResponseDataValue,
  TResponseHiddenFieldsFilter,
  TResponseTtc,
  TResponseWithQuotas,
  TSurveyContactAttributes,
  TSurveyMetaFieldFilter,
} from "@formbricks/types/responses";
import { formatFieldNameToTitleCase } from "@formbricks/types/safe-identifier";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { earlierTextsIn } from "@formbricks/types/surveys/earlier-labels";
import {
  TSurveyElement,
  TSurveyMultipleChoiceElement,
  TSurveyPictureSelectionElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { listFormFieldAnswers } from "@formbricks/types/surveys/form-fields";
import {
  findByLocalizedLabel,
  getLabelInLanguage,
  getOwnLabelInLanguage,
  matrixRowKeysOf,
} from "@formbricks/types/surveys/localized-label";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLanguageCode, getLocalizedValue } from "@/lib/i18n/utils";
import { replaceHeadlineRecall } from "@/lib/utils/recall";
import { displayEmbeddedValue } from "@/modules/embedded-data/lib/value-display";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { processResponseData } from "../responses";
import { getTodaysDateTimeFormatted } from "../time";
import { getFormattedDateTimeString } from "../utils/datetime";
import { sanitizeString } from "../utils/strings";
import { getFormFieldColumnName } from "./form-fields";

/**
 * Extracts choice IDs from response values for multiple choice elements
 * @param responseValue - The response value (string for single choice, array for multi choice)
 * @param element - The survey element containing choices
 * @param language - The language to match against (defaults to "default")
 * @returns Array of choice IDs
 */
export const extractChoiceIdsFromResponse = (
  responseValue: TResponseDataValue,
  element: TSurveyElement,
  language: string = "default"
): string[] => {
  if (
    element.type !== TSurveyElementTypeEnum.MultipleChoiceMulti &&
    element.type !== TSurveyElementTypeEnum.MultipleChoiceSingle &&
    element.type !== TSurveyElementTypeEnum.Ranking &&
    element.type !== TSurveyElementTypeEnum.PictureSelection
  ) {
    return [];
  }

  const isPictureSelection = element.type === TSurveyElementTypeEnum.PictureSelection;

  if (!responseValue) {
    return [];
  }

  // For picture selection elements, the response value is already choice ID(s)
  if (isPictureSelection) {
    if (Array.isArray(responseValue)) {
      // Multi-selection: array of choice IDs
      return responseValue.filter((id): id is string => typeof id === "string");
    } else if (typeof responseValue === "string") {
      // Single selection: single choice ID
      return [responseValue];
    }
    return [];
  }

  const defaultLanguage = language ?? "default";

  // The response language first, then any language, each before the options' earlier texts (ADR 0069).
  const findChoiceByLabel = (choiceLabel: string): string =>
    findByLocalizedLabel(element.choices, choiceLabel, defaultLanguage)?.id ?? "other";

  if (Array.isArray(responseValue)) {
    // Multiple choice case - response is an array of selected choice labels
    // Filter out empty string sentinel used as "other" marker in multipleChoiceMulti
    return responseValue
      .filter((v) => v !== "")
      .map(findChoiceByLabel)
      .filter((choiceId): choiceId is string => choiceId !== null);
  } else if (typeof responseValue === "string") {
    // Single choice case - response is a single choice label
    const choiceId = findChoiceByLabel(responseValue);
    return choiceId ? [choiceId] : [];
  }

  return [];
};

export const getChoiceIdByValue = (
  value: string,
  element: TSurveyMultipleChoiceElement | TSurveyRankingElement | TSurveyPictureSelectionElement,
  language: string = "default"
) => {
  if (element.type === TSurveyElementTypeEnum.PictureSelection) {
    return element.choices.find((choice) => choice.imageUrl === value)?.id ?? "other";
  }

  // The response language first: each choice's own text in it, then the default text an untranslated
  // choice shows there, then its earlier texts in it (ADR 0069). Only then the default language's texts and
  // earlier texts, so another choice's default text cannot take an answer given in the response language.
  // No other cross-language fallback: free text that happens to equal another language's label stays
  // "other".
  const match =
    element.choices.find((choice) => getOwnLabelInLanguage(choice.label, language) === value) ??
    element.choices.find((choice) => getLabelInLanguage(choice.label, language) === value) ??
    element.choices.find((choice) => earlierTextsIn(choice.earlierLabels, language).includes(value)) ??
    element.choices.find((choice) => choice.label.default === value) ??
    element.choices.find((choice) => earlierTextsIn(choice.earlierLabels, "default").includes(value));

  return match?.id ?? "other";
};

/**
 * The ttc bucket the server owns. A caller-supplied `_total` is dropped rather than trusted: it is
 * derived, so honouring one would let a caller disagree with the sum of its own buckets, and
 * `calculateTtcTotal` would then add it into the total a second time.
 */
export const TTC_TOTAL_KEY = "_total";

/**
 * Clamp each per-element time-to-complete into `[0, MAX_RESPONSE_TTC]` and drop any `_total`.
 *
 * Clamp rather than reject: `ttc` is client telemetry, and one absurd bucket from a laptop that slept
 * mid-survey should not cost a caller the whole response. Callers keep non-finite numbers out: the
 * request schemas' `z.number()` rejects NaN and Infinity, and stored-ttc callers filter with
 * `Number.isFinite` first.
 */
export const clampTtcBuckets = (ttc: Readonly<Record<string, number>>): TResponseTtc => {
  // Null-prototype: the keys are element ids, which the survey author chooses, so `__proto__` is a
  // legal one. On a plain `{}` it hits `Object.prototype`'s setter and the bucket vanishes silently.
  const clamped = Object.create(null) as TResponseTtc;

  for (const [key, value] of Object.entries(ttc)) {
    if (key === TTC_TOTAL_KEY) continue;
    clamped[key] = Math.min(Math.max(value, 0), MAX_RESPONSE_TTC);
  }

  return clamped;
};

export const calculateTtcTotal = (ttc: TResponseTtc) => {
  const result = { ...ttc };
  result[TTC_TOTAL_KEY] = Object.values(result).reduce((acc: number, val: number) => acc + val, 0);

  return result;
};

export const getResponsesFileName = (surveyName: string, extension: string) => {
  const sanitizedSurveyName = sanitizeString(surveyName);

  const formattedDateString = getTodaysDateTimeFormatted("-");
  return `export-${sanitizedSurveyName.split(" ").join("-")}-${formattedDateString}.${extension}`.toLocaleLowerCase();
};

/**
 * The four catalog entries whose values the export's fixed basic columns already carry — "Response
 * ID", "Survey ID", "Finished" and "Timestamp" (`createdAt`, which is what `startedAt` reads).
 * Skipped from the reserved column set so one fact never gets two columns.
 */
const EXPORT_BASICS_COVERED_RESERVED_NAMES = new Set(["responseId", "surveyId", "finished", "startedAt"]);

/**
 * The gates every reserved-entry consumer shares: shadowed entries drop (a declared field owns its
 * name) and `ipAddress` needs its capture toggle. What differs per surface is `isEligible` — which
 * entries are offered at all, and whether the anonymize toggle hides `privacy: "drop"` entries: the
 * filter picker does (`getReservedFilterEntries`), the export deliberately does not
 * (`getReservedExportEntries`).
 */
const gateReservedEntries = (
  survey: TSurvey,
  isEligible: (entry: TReservedFieldCatalogEntry) => boolean
): TReservedFieldCatalogEntry[] => {
  const elementIds = getElementsFromBlocks(survey.blocks).map((element) => element.id);
  const shadowingNames = listShadowingNames(getSurveyEmbeddedFields(survey), elementIds);

  return dropShadowedReservedEntries(RESERVED_FIELD_CATALOG, shadowingNames).filter((entry) => {
    if (!isEligible(entry)) return false;
    if (entry.name === "ipAddress" && !survey.isCaptureIpEnabled) return false;
    return true;
  });
};

/**
 * The reserved fields one survey's export carries as columns — the catalog, minus what cannot or
 * must not appear (ENG-1847).
 *
 * Catalog-derived on purpose: the previous column set was the FIRST response's `meta` keys, so a
 * first response missing `utmSource` meant no column at all, however many later responses carried
 * it — and headers came out as raw key paths (`userAgent - browser`). This set is stable per
 * survey, whatever any individual response holds.
 *
 * The filters, each a decision already made elsewhere and reused here:
 * - shadowed entries drop (`dropShadowedReservedEntries`) — a survey declaring `url` keeps its
 *   declared column and never gets the reserved one, same rule as the renderer and response table;
 * - the four facts the fixed basic columns already carry are skipped (one column per fact);
 * - `ipAddress` is only a column when the survey captures it (`isCaptureIpEnabled`).
 *
 * The anonymize toggle is deliberately NOT a gate here (ENG-2892). It acts at ingest
 * (`applyAnonymizePolicy`), so responses collected before it was turned on still hold `country`,
 * `browser`, `os` and `deviceType`; the response card and table keep showing them, and the toggle's
 * own description promises that responses already collected are not changed. Dropping the columns
 * hid that history from the CSV/XLSX alone. The columns stay, and anonymized responses export empty
 * cells for them through `projectReservedValues`.
 */
export const getReservedExportEntries = (survey: TSurvey): TReservedFieldCatalogEntry[] =>
  gateReservedEntries(survey, (entry) => !EXPORT_BASICS_COVERED_RESERVED_NAMES.has(entry.name));

/**
 * The export header for a reserved column. `formatFieldNameToTitleCase` rather than the localized
 * `getReservedFieldLabel`: export headers are a machine-facing contract, and localizing them would
 * make the column names depend on whichever operator happened to click download.
 */
export const getReservedExportHeader = (entry: TReservedFieldCatalogEntry): string =>
  formatFieldNameToTitleCase(entry.name);

/**
 * The reserved fields one survey's response filter may offer (ENG-1848) — the same list the
 * response table shows (`display !== "none"`), plus `durationSeconds`, whose `ttc._total` path the
 * ticket names explicitly even though the table hides it. The gates:
 * - shadowed entries drop — filters fail closed on a name the survey's declared fields own
 *   (`buildWhereClause` enforces the same rule server-side against crafted criteria);
 * - on an anonymized survey, `privacy: "drop"` entries are no longer captured, and `ipAddress` is
 *   only captured when `isCaptureIpEnabled` — offering either would let users build filters on what
 *   the survey no longer collects. The picker follows what the survey captures; the export
 *   (`getReservedExportEntries`) follows what its responses hold, so it keeps those columns.
 */
export const getReservedFilterEntries = (survey: TSurvey): TReservedFieldCatalogEntry[] =>
  gateReservedEntries(
    survey,
    (entry) =>
      (entry.display !== "none" || entry.name === "durationSeconds") &&
      !(survey.isAnonymizeResponsesEnabled && entry.privacy === "drop")
  );

/**
 * Upper bound on distinct dropdown options collected per field. Free-text fields like `url` or
 * `pageReferrer` are unbounded in practice, and the whole record ships to the client when the
 * filter opens; past this many options a dropdown is no better than the free-text input anyway.
 */
export const MAX_FILTER_VALUE_OPTIONS = 50;

const addBoundedValue = (values: Record<string, Set<string>>, key: string, value: string): void => {
  values[key] ??= new Set();
  if (values[key].size >= MAX_FILTER_VALUE_OPTIONS) return;
  values[key].add(value);
};

/**
 * Reserved filter entries the filter offers as typed text and "is set" only, with no list of observed
 * values: the survey invite's ID (ADR 0079) is different on every response, so its options would be fifty
 * random IDs, and "has an invite ID" is what the filter is for. It is also the one string entry that is
 * not a `meta` path, which the distinct-value queries read.
 */
const RESERVED_FILTER_ENTRIES_WITHOUT_OBSERVED_VALUES: ReadonlySet<string> = new Set(["inviteId"]);

/** The reserved filter entries that offer a list of observed values: string-typed, read from `meta`. */
export const getReservedFilterValueEntries = (survey: TSurvey): TReservedFieldCatalogEntry[] =>
  getReservedFilterEntries(survey).filter(
    (entry) => entry.dataType === "string" && !RESERVED_FILTER_ENTRIES_WITHOUT_OBSERVED_VALUES.has(entry.name)
  );

/**
 * Observed values for the string-typed reserved filter fields, through the shared projection — so
 * `redactQuery` entries (url, pageReferrer) never leak query strings into the filter dropdown.
 * Number-typed entries are skipped: they get a numeric input, not an options list.
 */
export const getResponseReservedFilterValues = (
  survey: TSurvey,
  responses: TEmbeddedValueResponse[]
): TSurveyMetaFieldFilter => {
  const entries = getReservedFilterValueEntries(survey);
  const values: Record<string, Set<string>> = {};

  responses.forEach((response) => {
    const projected = projectReservedValues(entries, response);
    entries.forEach((entry) => {
      const value = projected[entry.name];
      if (typeof value !== "string" || value.length === 0) return;
      addBoundedValue(values, entry.name, value);
    });
  });

  return Object.fromEntries(Object.entries(values).map(([name, set]) => [name, Array.from(set)]));
};

/** Observed values for string-typed computed embedded fields, keyed by storageKey (ENG-1848). */
export const getResponseVariableFilterValues = (
  survey: TSurvey,
  responses: Pick<TResponse, "variables">[]
): TSurveyMetaFieldFilter => {
  const stringFields = getComputedEmbeddedFields(survey).filter(({ field }) => field.dataType === "string");
  const values: Record<string, Set<string>> = {};

  responses.forEach((response) => {
    stringFields.forEach(({ link }) => {
      const value = response.variables?.[link.storageKey];
      if (typeof value !== "string" || value.length === 0) return;
      addBoundedValue(values, link.storageKey, value);
    });
  });

  return Object.fromEntries(Object.entries(values).map(([key, set]) => [key, Array.from(set)]));
};

/**
 * The export's element column headers, one row per element — two for the types that add an Option ID. A form
 * has one per field, named by its field code.
 */
const exportElementHeadlines = (survey: TSurvey): string[][] => {
  const modifiedSurvey = replaceHeadlineRecall(survey, "default");

  const modifiedElements = getElementsFromBlocks(modifiedSurvey.blocks);

  return modifiedElements.map((element, idx) => {
    const headline = getTextContent(getLocalizedValue(element.headline, "default")) ?? element.id;
    if (element.type === TSurveyElementTypeEnum.Matrix) {
      return element.rows.map((row) => {
        return `${idx + 1}. ${headline} - ${getTextContent(getLocalizedValue(row.label, "default"))}`;
      });
    } else if (element.type === TSurveyElementTypeEnum.FormFields) {
      return element.fields.map((_, index) => getFormFieldColumnName(element, index));
    } else if (
      element.type === TSurveyElementTypeEnum.MultipleChoiceMulti ||
      element.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
      element.type === TSurveyElementTypeEnum.Ranking
    ) {
      return [`${idx + 1}. ${headline}`, `${idx + 1}. ${headline} - Option ID`];
    } else {
      return [`${idx + 1}. ${headline}`];
    }
  });
};

/** Written unconditionally or not at all, so they are not derivable from the survey. */
const FIXED_EXPORT_HEADERS = [
  "No.",
  "Response ID",
  "Timestamp",
  "Finished",
  "Survey ID",
  "Formbricks ID (internal)",
  "User ID",
  "Tags",
  // The two conditional columns, reserved whether or not this survey has them — see below.
  "Quotas",
  "Verified Email",
];

/**
 * Every export column an Embedded Data label must not land on (ENG-3233).
 *
 * `getResponsesJson` builds each row as one flat object keyed by header, so two columns sharing a
 * string are not two columns: the later write wins and the earlier value never reaches the file. A
 * *storage* key could never collide with `Response ID` — it is a safe identifier — but a library
 * field's display name is free text, so labelling the ingested group by name made it reachable.
 * Seeding `labelEmbeddedFields` with the rest of the schema keeps its collision rule covering the
 * whole row rather than only its own group.
 *
 * Deterministic on `(survey, responses)` alone, which is what stops the header row and the cells
 * disagreeing — they are built by two functions and must reach the same labels. That is also why
 * `Quotas` and `Verified Email` are reserved unconditionally: over-reserving only disambiguates a
 * label that need not have been, while reserving in one caller and not the other would put a value
 * back under the wrong header.
 */
export const reservedExportHeaders = (
  survey: TSurvey,
  userAttributes: readonly string[]
): ReadonlySet<string> =>
  new Set([
    ...FIXED_EXPORT_HEADERS,
    ...getReservedExportEntries(survey).map(getReservedExportHeader),
    ...exportElementHeadlines(survey).flat(),
    ...getComputedEmbeddedFields(survey).map(({ field }) => field.name),
    ...userAttributes.map((a) => `person.${a}`),
  ]);

/**
 * Adds the contact attribute keys of `responses` to `keys`, each key once, in the order first seen. The
 * export reads them across every response it writes, a batch at a time, to settle its `person.*` columns
 * before the first row goes out.
 */
export const addContactAttributeKeys = (
  keys: Set<string>,
  responses: readonly { contactAttributes: unknown }[]
): void => {
  for (const { contactAttributes } of responses) {
    // A stored JSON value: only an object has keys to add.
    if (
      typeof contactAttributes !== "object" ||
      contactAttributes === null ||
      Array.isArray(contactAttributes)
    )
      continue;
    for (const key of Object.keys(contactAttributes)) keys.add(key);
  }
};

/**
 * The export's column groups. `userAttributes` is every contact attribute key the matching responses
 * carry, which the `person.*` columns are made of and which hidden-field labels are told apart from.
 */
export const extractSurveyDetails = (survey: TSurvey, userAttributes: readonly string[]) => {
  const metaDataFields = getReservedExportEntries(survey).map(getReservedExportHeader);
  const elements = exportElementHeadlines(survey);

  // ENG-1837: the two column groups keep today's order, which `inlineSurveyEmbeddedFields`
  // preserves. Both are labelled by name — ENG-3233 moved the ingested group off its storage key,
  // which stays the address `getResponsesJson` reads each cell from.
  const hiddenFields = labelEmbeddedFields(
    getIngestedEmbeddedFields(survey),
    reservedExportHeaders(survey, userAttributes)
  ).map(({ label }) => label);
  const variables = getComputedEmbeddedFields(survey).map(({ field }) => field.name);

  return {
    metaDataFields,
    elements,
    hiddenFields,
    variables,
    userAttributes: Array.from(new Set(userAttributes)),
  };
};

/**
 * One export row, keyed by column label.
 *
 * Null-prototype on purpose. Most keys written into a row below are user-supplied text — a question
 * headline, an embedded field's display name, a contact attribute — and on an ordinary object the
 * key `__proto__` does not create an own property: the assignment runs `Object.prototype`'s
 * inherited setter and the value is discarded. The column then renders as `{}` in CSV and as no cell
 * at all in XLSX. Storage keys are safe identifiers and were never affected, so this only reaches a
 * surface where a *display name* becomes a key.
 *
 * Fixed here rather than by sanitizing each label: the label is legitimate data and should survive
 * into the file under the name its author gave it.
 *
 * Both writers stay happy — `convertToCsv` and the Standard file writers read cells as `row[header]`
 * against the header list, and neither iterates the row nor calls `hasOwnProperty` on it.
 */
const newExportRow = (fixedColumns: Record<string, string | number>): Record<string, string | number> =>
  Object.assign(Object.create(null) as Record<string, string | number>, fixedColumns);

/**
 * The rows of the Standard export for `responses`, one object per response keyed by column header.
 *
 * The export calls this once per batch as it streams, so every input the headers depend on is a
 * parameter, not read off `responses`: `userAttributes` is the contact attribute keys of the whole
 * export (the labels of hidden fields are told apart from them), and `firstRowNumber` is the `No.` of
 * the first response, so the numbering carries on across batches.
 */
export const getResponsesJson = (
  survey: TSurvey,
  responses: TResponseWithQuotas[],
  elementsHeadlines: string[][],
  userAttributes: readonly string[],
  isQuotasAllowed: boolean = false,
  timeZone: string = "UTC",
  firstRowNumber: number = 1
): Record<string, string | number>[] => {
  const jsonData: Record<string, string | number>[] = [];
  const reservedEntries = getReservedExportEntries(survey);
  // Hoisted out of the per-response loop: the definitions are the survey's, not the response's.
  const ingestedFields = labelEmbeddedFields(
    getIngestedEmbeddedFields(survey),
    reservedExportHeaders(survey, userAttributes)
  );
  const computedFields = getComputedEmbeddedFields(survey);
  const elements = getElementsFromBlocks(survey.blocks);

  responses.forEach((response, idx) => {
    // basic response details
    jsonData.push(
      newExportRow({
        "No.": firstRowNumber + idx,
        "Response ID": response.id,
        Timestamp: getFormattedDateTimeString(response.createdAt, timeZone),
        Finished: response.finished ? "Yes" : "No",
        "Survey ID": response.surveyId,
        "Formbricks ID (internal)": response.contact?.id ?? "",
        "User ID": response.contact?.userId ?? "",
        Tags: response.tags.map((tag) => tag.name).join(", "),
      })
    );

    if (isQuotasAllowed) {
      jsonData[idx]["Quotas"] = response.quotas?.map((quota) => quota.name).join(", ") ?? "";
    }

    // Reserved fields, through the same projection recall/logic read (coercion to the declared
    // dataType, booleans stringified, `redactQuery` honoured). Every column gets a cell — absent
    // values as "" — so rows stay aligned with the stable header set.
    const reservedValues = projectReservedValues(reservedEntries, response);
    reservedEntries.forEach((entry) => {
      jsonData[idx][getReservedExportHeader(entry)] = reservedValues[entry.name] ?? "";
    });

    // survey response data
    elementsHeadlines.forEach((elementHeadline, elementIndex) => {
      const element = elements[elementIndex];
      const answer = response.data[element.id];

      if (element.type === TSurveyElementTypeEnum.Matrix) {
        // For matrix elements, we need to handle each row separately. The answer is keyed by the row
        // label in the respondent's language (as the summary reads it); the default-language label is
        // the fallback, which is what answers given in the default language are stored under.
        const responseLanguageCode = getLanguageCode(survey.languages, response.language);
        // Each key is the one row's it names, earlier texts included (ADR 0069).
        const rowAnswers = (answer ?? {}) as Record<string, string>;
        const rowKeys = matrixRowKeysOf(element.rows, rowAnswers, responseLanguageCode);
        elementHeadline.forEach((headline, index) => {
          if (answer) {
            const row = element.rows[index];
            const rowKey = row ? rowKeys.get(row) : undefined;
            jsonData[idx][headline] = rowKey ? rowAnswers[rowKey] : "";
          }
        });
      } else if (element.type === TSurveyElementTypeEnum.FormFields) {
        listFormFieldAnswers(element, answer).forEach(({ value }, index) => {
          jsonData[idx][elementHeadline[index]] = value ?? "";
        });
      } else if (
        element.type === TSurveyElementTypeEnum.MultipleChoiceMulti ||
        element.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
        element.type === TSurveyElementTypeEnum.Ranking
      ) {
        // Set the main response value
        jsonData[idx][elementHeadline[0]] = processResponseData(answer);

        // Set the option IDs using the reusable function
        if (elementHeadline[1]) {
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty language reads as the default
          const choiceIds = extractChoiceIdsFromResponse(answer, element, response.language || "default");
          jsonData[idx][elementHeadline[1]] = choiceIds.join(", ");
        }
      } else {
        jsonData[idx][elementHeadline[0]] = processResponseData(answer);
      }
    });

    // The raw slot, uncoerced and with no default substituted: a response written before this field
    // existed has no key, and the cell must stay empty rather than display a value that run never
    // produced. (This is why the export does not read through `resolveEmbeddedValue`.)
    // A true/false field (ENG-6973) is written `true` / `false`.
    computedFields.forEach(({ field, link }) => {
      const answer = response.variables[link.storageKey];
      jsonData[idx][field.name] = typeof answer === "boolean" ? String(answer) : answer;
    });

    userAttributes.forEach((attribute) => {
      jsonData[idx][`person.${attribute}`] = response.contactAttributes?.[attribute] ?? "";
    });

    // Hidden fields, keyed by the same labels `extractSurveyDetails` put in the header row — derived
    // from the survey here rather than taken as an argument, exactly like the computed group above,
    // so a cell and its column cannot be built from two different lists.
    //
    // A number stays a number (the ingest contract stores coerced values, so a `dataType: "number"`
    // field holds a real number and the XLSX cell should be numeric, not text).
    ingestedFields.forEach(({ link, label }) => {
      const value = response.data[link.storageKey];
      if (Array.isArray(value)) {
        jsonData[idx][label] = value.join("; ");
      } else if (typeof value === "number") {
        jsonData[idx][label] = value;
      } else {
        jsonData[idx][label] = processResponseData(value);
      }
    });

    if (survey.isVerifyEmailEnabled) {
      const verifiedEmail = response.data["verifiedEmail"];
      jsonData[idx]["Verified Email"] = processResponseData(verifiedEmail);
    }
  });

  return jsonData;
};

export const getResponseContactAttributes = (
  responses: Pick<TResponse, "contactAttributes" | "data" | "meta">[]
): TSurveyContactAttributes => {
  const attributes: TSurveyContactAttributes = {};

  responses.forEach((response) => {
    Object.keys(response.contactAttributes ?? {}).forEach((key) => {
      if (response.contactAttributes && attributes[key]) {
        attributes[key].push(response.contactAttributes[key]);
      } else if (response.contactAttributes) {
        attributes[key] = [response.contactAttributes[key]];
      }
    });
  });

  Object.keys(attributes).forEach((key) => {
    attributes[key] = Array.from(new Set(attributes[key]));
  });

  return attributes;
};

export const getResponseMeta = (
  responses: Pick<TResponse, "contactAttributes" | "data" | "meta">[]
): TSurveyMetaFieldFilter => {
  const meta: { [key: string]: Set<string> } = {};

  responses.forEach((response) => {
    Object.entries(response.meta).forEach(([key, value]) => {
      // Handling nested objects (like userAgent)
      if (key === "url") {
        if (!meta[key]) {
          meta[key] = new Set();
        }
        return;
      }
      if (typeof value === "object" && value !== null) {
        Object.entries(value).forEach(([nestedKey, nestedValue]) => {
          if (typeof nestedValue === "string" && nestedValue) {
            if (!meta[nestedKey]) {
              meta[nestedKey] = new Set();
            }
            meta[nestedKey].add(nestedValue);
          }
        });
      } else if (typeof value === "string" && value) {
        if (!meta[key]) {
          meta[key] = new Set();
        }
        meta[key].add(value);
      }
    });
  });

  // Convert Set to Array
  const result = Object.fromEntries(
    Object.entries(meta).map(([key, valueSet]) => [key, Array.from(valueSet)])
  );

  return result;
};

export const getResponseHiddenFields = (
  survey: TSurvey,
  responses: Pick<TResponse, "contactAttributes" | "data" | "meta">[]
): TResponseHiddenFieldsFilter => {
  const hiddenFields: { [key: string]: Set<string> } = {};

  const surveyHiddenFields = getIngestedStorageKeys(survey);
  const hasHiddenFields = surveyHiddenFields.length > 0;

  if (hasHiddenFields) {
    // adding hidden fields to meta
    surveyHiddenFields.forEach((fieldId) => {
      hiddenFields[fieldId] = new Set();
    });

    responses.forEach((response) => {
      // Handling data fields(Hidden fields)
      surveyHiddenFields.forEach((fieldId) => {
        // Same widening as the three analysis surfaces (ENG-3266): a `number` field stores a JSON
        // number, so the old `typeof === "string"` gate offered no values at all for one, leaving
        // it filterable in name only. `boolean` never reaches here — `surveys.ts` hardcodes its
        // two options — but it costs nothing to read the same way.
        const hiddenFieldValue = displayEmbeddedValue(response.data[fieldId]);
        if (hiddenFieldValue) {
          hiddenFields[fieldId].add(hiddenFieldValue);
        }
      });
    });
  }

  // Convert Set to Array
  const result = Object.fromEntries(
    Object.entries(hiddenFields).map(([key, valueSet]) => [key, Array.from(valueSet)])
  );

  return result;
};

/**
 * Canonicalize a response's language code on write (ENG-1067). SDK clients — especially stale or
 * anonymous caches — can submit a legacy code (e.g. "hi") at any point; storing its canonical BCP-47
 * form ("hi-IN") keeps the Response table canonical. The "default" sentinel and unresolvable values
 * are preserved (normalizeLanguageCode returns null → keep the trimmed code).
 *
 * `null`/`undefined` pass through unchanged; blank/whitespace-only strings are treated as absent
 * (→ `undefined`) so they're never persisted as an empty `language`.
 */
export const normalizeResponseLanguage = (language: string | null | undefined): string | null | undefined => {
  if (language == null) return language;
  const trimmed = language.trim();
  if (!trimmed) return undefined;
  return normalizeLanguageCode(trimmed) ?? trimmed;
};
