import "server-only";
import { type TResponseData, type TResponseInput, type TResponseTtc } from "@formbricks/types/responses";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { getLocalizedValue } from "@/lib/i18n/utils";

// Types and survey-element helpers shared by example-response planning and open-text generation.
export const DEFAULT_LANGUAGE = "default";

// Wire format for Address/ContactInfo responses is a fixed-length string array;
// hidden fields contribute empty strings at their position. Order must match
// `convertToValueArray` in the respective survey-runtime elements.
export const ADDRESS_FIELD_ORDER = [
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "zip",
  "country",
] as const;
export const CONTACT_INFO_FIELD_ORDER = ["firstName", "lastName", "email", "phone", "company"] as const;

export type TAddressField = (typeof ADDRESS_FIELD_ORDER)[number];
export type TContactInfoField = (typeof CONTACT_INFO_FIELD_ORDER)[number];

export type TExampleSentiment = "promoter" | "positive" | "neutral" | "skeptical" | "detractor";
export type TExampleVerbosity = "brief" | "normal" | "detailed";
type TExamplePolish = "clean" | "casual" | "rough";

export type TExampleRespondentProfile = {
  sentiment: TExampleSentiment;
  persona: string;
  verbosity: TExampleVerbosity;
  polish: TExamplePolish;
  priorities: string[];
};

export type TExampleResponsePlanRow = {
  rowId: string;
  profile: TExampleRespondentProfile;
  data: TResponseData;
  ttc: TResponseTtc;
  finished: boolean;
  endingId: string | null;
  language: string | null;
  meta: NonNullable<TResponseInput["meta"]>;
  createdAt: Date;
  openTextElementIds: string[];
};

// Editor-generated headlines often arrive as HTML (e.g. <p><b><strong>...</strong></b></p>).
// Strip tags + decode common entities so the text we hand to the LLM and the
// fallback keyword matcher is plain prose, not markup.

// Single-pass scanner — explicit linear traversal so there's no regex
// quantifier for static analyzers to flag (ReDoS).
const removeHtmlTags = (value: string): string => {
  let out = "";
  let insideTag = false;
  for (const ch of value) {
    if (ch === "<") {
      insideTag = true;
    } else if (ch === ">" && insideTag) {
      insideTag = false;
      out += " ";
    } else if (!insideTag) {
      out += ch;
    }
  }
  return out;
};

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

// One pass, so the `&` that `&amp;` decodes to is never read again: `&amp;lt;` stays `&lt;`.
const decodeHtmlEntities = (value: string): string =>
  value.replaceAll(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (entity) => HTML_ENTITIES[entity]);

export const stripHtml = (value: string): string =>
  decodeHtmlEntities(removeHtmlTags(value)).replaceAll(/\s+/g, " ").trim();

export const plainHeadline = (element: TSurveyElement | undefined): string =>
  element ? stripHtml(getLocalizedValue(element.headline, DEFAULT_LANGUAGE)) : "";

export const plainSubheader = (element: TSurveyElement | undefined): string => {
  const raw = element ? getLocalizedValue(element.subheader, DEFAULT_LANGUAGE) : "";
  return raw ? stripHtml(raw) : "";
};

// Modern surveys store this in `survey.blocks[].elements`; `survey.questions`
// is the v1-compat field and may be empty. Walk both, de-dupe by id.
export const collectSurveyElements = (survey: TSurvey): TSurveyElement[] => {
  const byId = new Map<string, TSurveyElement>();
  for (const block of survey.blocks ?? []) {
    for (const element of block.elements ?? []) {
      byId.set(element.id, element);
    }
  }
  for (const question of survey.questions ?? []) {
    if (!byId.has(question.id)) byId.set(question.id, question as unknown as TSurveyElement);
  }
  return [...byId.values()];
};

export const labelsForChoices = (
  element: Extract<
    TSurveyElement,
    {
      type:
        | TSurveyElementTypeEnum.MultipleChoiceSingle
        | TSurveyElementTypeEnum.MultipleChoiceMulti
        | TSurveyElementTypeEnum.Ranking;
    }
  >
): string[] => element.choices.map((c) => getLocalizedValue(c.label, DEFAULT_LANGUAGE)).filter(Boolean);

export const pictureSelectionIds = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.PictureSelection }>
): string[] => element.choices.map((c) => c.id).filter(Boolean);

export const matrixLabels = (element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Matrix }>) => ({
  rows: element.rows.map((r) => getLocalizedValue(r.label, DEFAULT_LANGUAGE)).filter(Boolean),
  columns: element.columns.map((c) => getLocalizedValue(c.label, DEFAULT_LANGUAGE)).filter(Boolean),
});

export const hashString = (value: string): number =>
  Array.from(value).reduce((acc, char) => (acc * 31 + (char.codePointAt(0) ?? 0)) % 997, 0);

export const SUPPORTED_ELEMENT_TYPES = new Set<TSurveyElementTypeEnum>([
  TSurveyElementTypeEnum.OpenText,
  TSurveyElementTypeEnum.MultipleChoiceSingle,
  TSurveyElementTypeEnum.MultipleChoiceMulti,
  TSurveyElementTypeEnum.Rating,
  TSurveyElementTypeEnum.NPS,
  TSurveyElementTypeEnum.CSAT,
  TSurveyElementTypeEnum.CES,
  TSurveyElementTypeEnum.Date,
  TSurveyElementTypeEnum.Ranking,
  TSurveyElementTypeEnum.Matrix,
  TSurveyElementTypeEnum.Address,
  TSurveyElementTypeEnum.ContactInfo,
  TSurveyElementTypeEnum.FormFields,
  TSurveyElementTypeEnum.PictureSelection,
  TSurveyElementTypeEnum.Consent,
]);

export const isElementSupportedForGeneration = (element: TSurveyElement): boolean => {
  switch (element.type) {
    case TSurveyElementTypeEnum.OpenText:
    case TSurveyElementTypeEnum.Rating:
    case TSurveyElementTypeEnum.NPS:
    case TSurveyElementTypeEnum.Consent:
    case TSurveyElementTypeEnum.CSAT:
    case TSurveyElementTypeEnum.CES:
    case TSurveyElementTypeEnum.Date:
      return true;
    case TSurveyElementTypeEnum.MultipleChoiceSingle:
    case TSurveyElementTypeEnum.MultipleChoiceMulti:
    case TSurveyElementTypeEnum.Ranking:
      return labelsForChoices(element).length > 0;
    case TSurveyElementTypeEnum.Matrix: {
      const { rows, columns } = matrixLabels(element);
      return rows.length > 0 && columns.length > 0;
    }
    case TSurveyElementTypeEnum.Address:
      return ADDRESS_FIELD_ORDER.some((field) => element[field].show);
    case TSurveyElementTypeEnum.PictureSelection:
      return pictureSelectionIds(element).length > 0;
    case TSurveyElementTypeEnum.ContactInfo:
      return CONTACT_INFO_FIELD_ORDER.some((field) => element[field].show);
    case TSurveyElementTypeEnum.FormFields:
      return element.fields.length > 0;
    default:
      return false;
  }
};
