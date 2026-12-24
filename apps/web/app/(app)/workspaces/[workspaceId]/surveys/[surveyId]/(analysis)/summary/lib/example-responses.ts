import "server-only";
import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import { type TResponseData, type TResponseInput, type TResponseTtc } from "@formbricks/types/responses";
import {
  type TSurveyElement,
  TSurveyElementTypeEnum,
  type TSurveyFormField,
} from "@formbricks/types/surveys/elements";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { buildOpenTextResponsesSchema, fillOpenTextAnswers } from "./example-responses-open-text";
import {
  ADDRESS_FIELD_ORDER,
  CONTACT_INFO_FIELD_ORDER,
  SUPPORTED_ELEMENT_TYPES,
  type TAddressField,
  type TContactInfoField,
  type TExampleRespondentProfile,
  type TExampleResponsePlanRow,
  collectSurveyElements,
  hashString,
  isElementSupportedForGeneration,
  labelsForChoices,
  matrixLabels,
  pictureSelectionIds,
} from "./example-responses-shared";

export const EXAMPLE_RESPONSE_COUNT = 20;
// Impression-only displays simulate respondents who saw the survey but didn't
// submit. Combined with the response count, the dashboard's completion rate
// lands around 62% — close to typical web survey benchmarks.
export const EXAMPLE_IMPRESSION_ONLY_COUNT = 6;
export const EXAMPLE_AI_GENERATED_TAG_NAME = "AI-generated example response";

// ~20% of synthetic responses are partial drop-offs to mirror typical survey
// abandonment. The remaining ~80% are finished.
const DROP_OFF_RATE = 0.2;
const RESPONSE_TIME_SPREAD_DAYS = 10;
// Realistic distributions for synthetic response metadata. Weighted toward
// common values so charts don't look uniformly random.
const META_BROWSERS = ["Chrome", "Chrome", "Chrome", "Safari", "Safari", "Firefox", "Edge"];
const META_DEVICES = ["desktop", "desktop", "desktop", "mobile", "mobile", "tablet"];
const META_OS = ["macOS", "Windows", "Windows", "iOS", "iOS", "Android", "Linux"];
const META_COUNTRIES = ["US", "US", "DE", "GB", "FR", "IN", "BR", "JP", "CA", "AU", "NL", "ES"];

// Rough ms-per-element bands used to fabricate per-element TTC. Mirrors what
// real respondents take so the analytics page's avg-time-per-question chart
// looks plausible. Values are intentionally coarse — we only need shape, not
// fidelity.
const TTC_BANDS_MS: Partial<Record<TSurveyElementTypeEnum, [number, number]>> = {
  [TSurveyElementTypeEnum.OpenText]: [8000, 30000],
  [TSurveyElementTypeEnum.MultipleChoiceSingle]: [2000, 7000],
  [TSurveyElementTypeEnum.MultipleChoiceMulti]: [4000, 12000],
  [TSurveyElementTypeEnum.Rating]: [2000, 5000],
  [TSurveyElementTypeEnum.NPS]: [2500, 6000],
  [TSurveyElementTypeEnum.CSAT]: [2000, 5000],
  [TSurveyElementTypeEnum.CES]: [3000, 7000],
  [TSurveyElementTypeEnum.Date]: [3000, 8000],
  [TSurveyElementTypeEnum.Ranking]: [8000, 20000],
  [TSurveyElementTypeEnum.Matrix]: [6000, 18000],
  [TSurveyElementTypeEnum.Address]: [15000, 45000],
  [TSurveyElementTypeEnum.ContactInfo]: [10000, 30000],
  [TSurveyElementTypeEnum.FormFields]: [10000, 30000],
  [TSurveyElementTypeEnum.PictureSelection]: [3000, 9000],
  [TSurveyElementTypeEnum.Consent]: [2000, 5000],
};
const DEFAULT_TTC_BAND_MS: [number, number] = [3000, 10000];

// CSPRNG is overkill for preview data, but using node:crypto here avoids
// tripping static-analysis PRNG warnings; cost is negligible at this volume.
const RANDOM_FLOAT_DENOMINATOR = 2 ** 32;
const randomFloat = (): number => randomInt(RANDOM_FLOAT_DENOMINATOR) / RANDOM_FLOAT_DENOMINATOR;
const pickFrom = <T>(arr: readonly T[]): T => arr[randomInt(arr.length)];
const randomIntInclusive = (min: number, max: number): number => randomInt(min, max + 1);

export type TGeneratedExampleDisplay = {
  createdAt: Date;
};

export type TGeneratedExampleDataset = {
  responses: TGeneratedExampleResponse[];
  displays: TGeneratedExampleDisplay[];
  tagName: typeof EXAMPLE_AI_GENERATED_TAG_NAME;
};

const RESPONDENT_PROFILE_PRESETS: TExampleRespondentProfile[] = (
  [
    ["promoter", "product manager at a growing SaaS team", "detailed", "clean", "team adoption", "speed"],
    ["positive", "founder at a small company", "brief", "casual", "cost", "setup"],
    ["neutral", "operations lead comparing internal tools", "normal", "clean", "reliability", "reporting"],
    [
      "skeptical",
      "software engineer maintaining data workflows",
      "normal",
      "rough",
      "missing features",
      "reliability",
    ],
    ["positive", "customer success manager", "detailed", "clean", "team adoption", "support"],
    ["promoter", "executive stakeholder", "brief", "clean", "reporting", "speed"],
    ["neutral", "designer running user research", "detailed", "casual", "setup", "team adoption"],
    [
      "detractor",
      "developer evaluating the product for a side project",
      "brief",
      "rough",
      "cost",
      "missing features",
    ],
    ["positive", "analytics owner at a mid-market team", "normal", "clean", "reporting", "reliability"],
    ["skeptical", "team lead with a busy roadmap", "normal", "casual", "speed", "setup"],
  ] as const
).map(([sentiment, persona, verbosity, polish, priorityA, priorityB]) => ({
  sentiment,
  persona,
  verbosity,
  polish,
  priorities: [priorityA, priorityB],
}));

const ADDRESS_FIXTURES: Array<Record<TAddressField, string>> = (
  [
    ["14 Example Lane", "", "Springfield", "IL", "62701", "US"],
    ["82 Demo Street", "Suite 4", "Berlin", "BE", "10115", "DE"],
    ["5 Sample Road", "", "London", "", "SW1A 1AA", "GB"],
    ["31 Test Avenue", "Floor 2", "Toronto", "ON", "M5H 2N2", "CA"],
    ["9 Fictional Blvd", "", "Sydney", "NSW", "2000", "AU"],
  ] as const
).map(([addressLine1, addressLine2, city, state, zip, country]) => ({
  addressLine1,
  addressLine2,
  city,
  state,
  zip,
  country,
}));

const CONTACT_INFO_FIXTURES: Array<Record<TContactInfoField, string>> = (
  [
    ["Alex", "Morgan", "alex.morgan@example.com", "+1 555 0101", "Example Labs"],
    ["Jamie", "Taylor", "jamie.taylor@example.com", "+44 20 7946 0102", "Demo Works"],
    ["Sam", "Rivers", "sam.rivers@example.com", "+49 30 1234 0103", "Sample Systems"],
    ["Riley", "Chen", "riley.chen@example.com", "+61 2 5550 0104", "Fictional Studio"],
    ["Jordan", "Lee", "jordan.lee@example.com", "+1 555 0105", "Placeholder Co"],
  ] as const
).map(([firstName, lastName, email, phone, company]) => ({
  firstName,
  lastName,
  email,
  phone,
  company,
}));

const transformAnswerForElement = (element: TSurveyElement, value: unknown): unknown => {
  switch (element.type) {
    case TSurveyElementTypeEnum.Address: {
      if (typeof value !== "object" || value === null) return undefined;
      const obj = value as Partial<Record<TAddressField, string>>;
      return ADDRESS_FIELD_ORDER.map((f) => obj[f] ?? "");
    }
    case TSurveyElementTypeEnum.ContactInfo: {
      if (typeof value !== "object" || value === null) return undefined;
      const obj = value as Partial<Record<TContactInfoField, string>>;
      return CONTACT_INFO_FIELD_ORDER.map((f) => obj[f] ?? "");
    }
    default:
      return value;
  }
};

export type TExampleResponseSchemaContext = {
  supportedElementIds: string[];
  openTextElementIds: string[];
};

export const buildExampleResponsesSchema = (
  survey: TSurvey
): { schema: z.ZodType; ctx: TExampleResponseSchemaContext } => {
  const supportedElements = collectSurveyElements(survey).filter(
    (element) => SUPPORTED_ELEMENT_TYPES.has(element.type) && isElementSupportedForGeneration(element)
  );
  const openTextElementIds = supportedElements
    .filter((element) => element.type === TSurveyElementTypeEnum.OpenText)
    .map((element) => element.id);

  return {
    schema: buildOpenTextResponsesSchema(),
    ctx: {
      supportedElementIds: supportedElements.map((element) => element.id),
      openTextElementIds,
    },
  };
};

export type TGenerateExampleResponsesArgs = {
  survey: TSurvey;
  organizationId: string;
  workspaceId: string;
  userId: string;
};

export type TGeneratedExampleResponse = {
  data: TResponseData;
  ttc: TResponseTtc;
  finished: boolean;
  endingId: string | null;
  language: string | null;
  meta: NonNullable<TResponseInput["meta"]>;
  createdAt: Date;
};

const buildRespondentProfiles = (count: number): TExampleRespondentProfile[] =>
  Array.from(
    { length: count },
    (_, index) => RESPONDENT_PROFILE_PRESETS[index % RESPONDENT_PROFILE_PRESETS.length]
  );

// Picks an enabled non-default survey language ~30% of the time, otherwise the survey's default
// language code. Mirrors a real distribution where most respondents answer in the default.
//
// The default's code rather than null: a real respondent's answer carries it too, because the
// renderer resolves its "default" sentinel to that code before the response is created. Leaving
// null here published the feedback record with no language, so generated responses landed in the
// dashboard's "Not specified" bucket and skewed the Language breakdown (ENG-2838).
//
// A survey with no configured languages keeps returning null: it declares no language, so there is
// no code to assert - the same rule the renderer applies.
const pickResponseLanguage = (survey: TSurvey): string | null => {
  const languages = survey.languages ?? [];
  const defaultCode = languages.find((l) => l.default)?.language.code ?? null;
  const enabledNonDefault = languages.filter((l) => l.enabled && !l.default);

  if (enabledNonDefault.length === 0 || randomInt(10) >= 3) return defaultCode;
  return pickFrom(enabledNonDefault).language.code;
};

const buildResponseMeta = (): NonNullable<TResponseInput["meta"]> => ({
  source: "example-generation",
  userAgent: {
    browser: pickFrom(META_BROWSERS),
    device: pickFrom(META_DEVICES),
    os: pickFrom(META_OS),
  },
  country: pickFrom(META_COUNTRIES),
});

// Spread createdAt across the last N days, weighted slightly toward more
// recent dates so the responses-over-time chart trends upward.
const pickCreatedAt = (): Date => {
  const now = Date.now();
  const skew = randomFloat() ** 1.6; // bias toward 0 → more recent
  const daysAgo = skew * RESPONSE_TIME_SPREAD_DAYS;
  return new Date(now - daysAgo * 24 * 60 * 60 * 1000);
};

const ttcForElement = (element: TSurveyElement): number => {
  const band = TTC_BANDS_MS[element.type] ?? DEFAULT_TTC_BAND_MS;
  return randomIntInclusive(band[0], band[1]);
};

const shouldSkipOptionalElement = (element: TSurveyElement, rowIndex: number): boolean => {
  if (element.required) return false;
  return (hashString(element.id) + rowIndex) % 5 === 0;
};

const getLumpyIndex = (optionCount: number, rowIndex: number): number => {
  if (optionCount <= 1) return 0;
  const lumpyPattern = [0, 0, 1, 0, 2, 1, 0, 3, 1, 4];
  return Math.min(lumpyPattern[rowIndex % lumpyPattern.length], optionCount - 1);
};

const getScoreForProfile = (
  profile: TExampleRespondentProfile,
  rowIndex: number,
  min: number,
  max: number
): number => {
  const clampedMax = Math.max(min, max);
  const span = clampedMax - min;
  const top = clampedMax;
  const high = min + Math.max(0, Math.round(span * 0.75));
  const middle = min + Math.max(0, Math.round(span * 0.5));
  const low = min + Math.max(0, Math.round(span * 0.25));

  switch (profile.sentiment) {
    case "promoter":
      return rowIndex % 2 === 0 ? top : Math.max(min, top - 1);
    case "positive":
      return Math.max(min, rowIndex % 3 === 0 ? high : top);
    case "neutral":
      return Math.min(clampedMax, rowIndex % 2 === 0 ? middle : middle + 1);
    case "skeptical":
      return Math.max(min, rowIndex % 2 === 0 ? low : middle);
    case "detractor":
      return Math.max(min, rowIndex % 2 === 0 ? min : low);
  }
  throw new Error("Unhandled respondent sentiment", { cause: profile.sentiment satisfies never });
};

const getNpsForProfile = (profile: TExampleRespondentProfile, rowIndex: number): number => {
  switch (profile.sentiment) {
    case "promoter":
      return rowIndex % 2 === 0 ? 10 : 9;
    case "positive":
      return rowIndex % 2 === 0 ? 9 : 8;
    case "neutral":
      return rowIndex % 2 === 0 ? 8 : 7;
    case "skeptical":
      return rowIndex % 2 === 0 ? 6 : 5;
    case "detractor":
      return rowIndex % 2 === 0 ? 3 : 2;
  }
  throw new Error("Unhandled respondent sentiment", { cause: profile.sentiment satisfies never });
};

const getIsoDateForRow = (rowIndex: number): string => {
  const daysAgo = ((rowIndex + 1) * 23) % 365;
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

const rotate = <T>(values: T[], startIndex: number): T[] => [
  ...values.slice(startIndex),
  ...values.slice(0, startIndex),
];

const pickAddressValue = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Address }>,
  rowIndex: number
): Partial<Record<TAddressField, string>> => {
  const fixture = ADDRESS_FIXTURES[rowIndex % ADDRESS_FIXTURES.length];
  return Object.fromEntries(
    ADDRESS_FIELD_ORDER.filter((field) => element[field].show).map((field) => [field, fixture[field]])
  );
};

const pickContactInfoValue = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.ContactInfo }>,
  rowIndex: number
): Partial<Record<TContactInfoField, string>> => {
  const fixture = CONTACT_INFO_FIXTURES[rowIndex % CONTACT_INFO_FIXTURES.length];
  return Object.fromEntries(
    CONTACT_INFO_FIELD_ORDER.filter((field) => element[field].show).map((field) => [field, fixture[field]])
  );
};

/** A form field's example answer, by the kind of text its input takes. */
const pickFormFieldValue = (field: TSurveyFormField, rowIndex: number): string => {
  const contact = CONTACT_INFO_FIXTURES[rowIndex % CONTACT_INFO_FIXTURES.length];
  switch (field.inputType) {
    case "email":
      return contact.email;
    case "phone":
      return contact.phone;
    case "url":
      return "https://example.com";
    case "number":
      return String((rowIndex % 9) + 1);
    default:
      return `${contact.firstName} ${contact.lastName}`;
  }
};

const buildClosedAnswerForElement = (
  element: TSurveyElement,
  profile: TExampleRespondentProfile,
  rowIndex: number
): unknown => {
  switch (element.type) {
    case TSurveyElementTypeEnum.OpenText:
      return undefined;
    case TSurveyElementTypeEnum.MultipleChoiceSingle: {
      const labels = labelsForChoices(element);
      return labels[getLumpyIndex(labels.length, rowIndex)];
    }
    case TSurveyElementTypeEnum.MultipleChoiceMulti: {
      const labels = labelsForChoices(element);
      const first = getLumpyIndex(labels.length, rowIndex);
      const picks = [labels[first]];
      if (labels.length > 1 && rowIndex % 3 !== 0) {
        picks.push(labels[(first + 1 + (rowIndex % (labels.length - 1))) % labels.length]);
      }
      return [...new Set(picks)];
    }
    case TSurveyElementTypeEnum.Rating:
      return getScoreForProfile(profile, rowIndex, 1, element.range ?? 5);
    case TSurveyElementTypeEnum.NPS:
      return getNpsForProfile(profile, rowIndex);
    case TSurveyElementTypeEnum.CSAT:
      return getScoreForProfile(profile, rowIndex, 1, element.range ?? 5);
    case TSurveyElementTypeEnum.CES:
      return getScoreForProfile(profile, rowIndex, 1, element.range);
    case TSurveyElementTypeEnum.Date:
      return getIsoDateForRow(rowIndex);
    case TSurveyElementTypeEnum.Ranking: {
      const labels = labelsForChoices(element);
      return rotate(labels, getLumpyIndex(labels.length, rowIndex));
    }
    case TSurveyElementTypeEnum.Matrix: {
      const { rows, columns } = matrixLabels(element);
      return Object.fromEntries(
        rows.map((row, index) => [row, columns[getLumpyIndex(columns.length, rowIndex + index)]])
      );
    }
    case TSurveyElementTypeEnum.Address:
      return pickAddressValue(element, rowIndex);
    case TSurveyElementTypeEnum.ContactInfo:
      return pickContactInfoValue(element, rowIndex);
    case TSurveyElementTypeEnum.FormFields:
      return Object.fromEntries(
        element.fields.map((field) => [field.id, pickFormFieldValue(field, rowIndex)])
      );
    case TSurveyElementTypeEnum.PictureSelection: {
      const ids = pictureSelectionIds(element);
      const first = getLumpyIndex(ids.length, rowIndex);
      if (!element.allowMulti || ids.length === 1) return [ids[first]];
      const picks = [ids[first]];
      if (rowIndex % 3 !== 0) picks.push(ids[(first + 1) % ids.length]);
      return [...new Set(picks)];
    }
    case TSurveyElementTypeEnum.Consent:
      return "accepted";
    default:
      return undefined;
  }
};

const applyDropOffToPlanRow = (
  row: TExampleResponsePlanRow,
  orderedElementIds: string[]
): TExampleResponsePlanRow => {
  if (orderedElementIds.length <= 1 || row.finished) return row;
  const rowNumber = Number(row.rowId.replace("row_", "")) || 0;
  const dropIndex = 1 + (rowNumber % (orderedElementIds.length - 1));
  const keptIds = new Set(orderedElementIds.slice(0, dropIndex));
  const newData: TResponseData = {};
  const newTtc: TResponseTtc = {};
  for (const id of keptIds) {
    if (row.data[id] !== undefined) newData[id] = row.data[id];
    if (row.ttc[id] !== undefined) newTtc[id] = row.ttc[id];
  }
  return {
    ...row,
    data: newData,
    ttc: newTtc,
    openTextElementIds: row.openTextElementIds.filter((id) => keptIds.has(id)),
  };
};

const buildExampleResponsePlan = (survey: TSurvey): TExampleResponsePlanRow[] => {
  const { ctx } = buildExampleResponsesSchema(survey);
  if (ctx.supportedElementIds.length === 0) {
    return [];
  }

  const elementsById = new Map(collectSurveyElements(survey).map((el) => [el.id, el]));
  const finishedEndingId = survey.endings?.[0]?.id ?? null;
  const profiles = buildRespondentProfiles(EXAMPLE_RESPONSE_COUNT);

  return profiles.map((profile, index) => {
    const data: TResponseData = {};
    const ttc: TResponseTtc = {};
    const openTextElementIds: string[] = [];

    for (const id of ctx.supportedElementIds) {
      const element = elementsById.get(id);
      if (!element || shouldSkipOptionalElement(element, index)) continue;

      if (element.type === TSurveyElementTypeEnum.OpenText) {
        openTextElementIds.push(id);
        ttc[id] = ttcForElement(element);
        continue;
      }

      const answer = buildClosedAnswerForElement(element, profile, index);
      const transformed = transformAnswerForElement(element, answer);
      if (transformed === undefined) continue;
      data[id] = transformed as TResponseData[string];
      ttc[id] = ttcForElement(element);
    }

    const isFinished = index >= Math.ceil(EXAMPLE_RESPONSE_COUNT * DROP_OFF_RATE);
    const row: TExampleResponsePlanRow = {
      rowId: `row_${index}`,
      profile,
      data,
      ttc,
      finished: isFinished,
      endingId: isFinished ? finishedEndingId : null,
      language: pickResponseLanguage(survey),
      meta: buildResponseMeta(),
      createdAt: pickCreatedAt(),
      openTextElementIds,
    };

    return applyDropOffToPlanRow(row, ctx.supportedElementIds);
  });
};

const toGeneratedResponse = (row: TExampleResponsePlanRow): TGeneratedExampleResponse => ({
  data: row.data,
  ttc: row.ttc,
  finished: row.finished,
  endingId: row.endingId,
  language: row.language,
  meta: row.meta,
  createdAt: row.createdAt,
});

export const generateExampleResponseDataset = async ({
  survey,
  organizationId,
  workspaceId,
  userId,
}: TGenerateExampleResponsesArgs): Promise<TGeneratedExampleDataset> => {
  const planRows = buildExampleResponsePlan(survey);
  if (planRows.length === 0) {
    return { responses: [], displays: [], tagName: EXAMPLE_AI_GENERATED_TAG_NAME };
  }

  // Shared across every chunked AI call below so PostHog groups them under one
  // $ai_trace per "Generate examples" click instead of N disconnected traces.
  const traceId = randomUUID();
  const rowsWithText = await fillOpenTextAnswers(
    survey,
    organizationId,
    workspaceId,
    userId,
    traceId,
    planRows
  );

  return {
    responses: rowsWithText.map(toGeneratedResponse),
    displays: buildExampleImpressionTimestamps(EXAMPLE_IMPRESSION_ONLY_COUNT).map((createdAt) => ({
      createdAt,
    })),
    tagName: EXAMPLE_AI_GENERATED_TAG_NAME,
  };
};

export const generateExampleResponses = async (
  args: TGenerateExampleResponsesArgs
): Promise<TGeneratedExampleResponse[]> => (await generateExampleResponseDataset(args)).responses;

export const toExampleResponseInput = (
  surveyId: string,
  workspaceId: string,
  generated: TGeneratedExampleResponse,
  displayId?: string
): TResponseInput => ({
  workspaceId,
  surveyId,
  finished: generated.finished,
  endingId: generated.endingId,
  language: generated.language ?? undefined,
  data: generated.data,
  ttc: generated.ttc,
  meta: generated.meta,
  ...(displayId ? { displayId } : {}),
});

// Builds timestamps for impression-only displays — same distribution shape as
// response createdAt so the two trends look consistent on the dashboard.
export const buildExampleImpressionTimestamps = (count: number): Date[] =>
  Array.from({ length: count }, () => pickCreatedAt());
