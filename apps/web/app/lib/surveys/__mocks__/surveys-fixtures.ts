import "@testing-library/jest-dom/vitest";
import { TFunction } from "i18next";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { DateRange } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import { generateElementAndFilterOptions } from "../surveys";

export const t = ((key: string) => key) as TFunction;

/** A survey as readers receive it: EmbeddedData rows inlined from the legacy columns (ENG-2412). */
const asRead = (survey: TSurvey): TSurvey => ({
  ...survey,
  embeddedFields: embeddedFieldsFromLegacyInput(survey),
});

export const genOptions = (
  survey: TSurvey,
  extra: Partial<Parameters<typeof generateElementAndFilterOptions>[0]> = {}
) =>
  generateElementAndFilterOptions({
    survey: asRead(survey),
    environmentTags: undefined,
    attributes: {},
    reservedValues: {},
    hiddenFields: {},
    variableValues: {},
    quotas: [],
    t,
    ...extra,
  });
export const survey = asRead({
  id: "survey1",
  name: "Test Survey",
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        {
          id: "openTextQ",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Open Text" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "mcSingleQ",
          type: TSurveyElementTypeEnum.MultipleChoiceSingle,
          headline: { default: "Multiple Choice Single" },
          required: false,
          choices: [{ id: "c1", label: { default: "Choice 1" } }],
          shuffleOption: "none",
        },
        {
          id: "mcMultiQ",
          type: TSurveyElementTypeEnum.MultipleChoiceMulti,
          headline: { default: "Multiple Choice Multi" },
          required: false,
          choices: [{ id: "c1", label: { default: "Choice 1" } }],
          shuffleOption: "none",
        },
        {
          id: "npsQ",
          type: TSurveyElementTypeEnum.NPS,
          headline: { default: "NPS" },
          required: false,
          lowerLabel: { default: "Not likely" },
          upperLabel: { default: "Very likely" },
        },
        {
          id: "ratingQ",
          type: TSurveyElementTypeEnum.Rating,
          headline: { default: "Rating" },
          required: false,
          scale: "number",
          range: 5,
          lowerLabel: { default: "Low" },
          upperLabel: { default: "High" },
        },
        {
          id: "ctaQ",
          type: TSurveyElementTypeEnum.CTA,
          headline: { default: "CTA" },
          required: false,
          buttonLabel: { default: "Click me" },
          buttonExternal: false,
        },
        {
          id: "consentQ",
          type: TSurveyElementTypeEnum.Consent,
          headline: { default: "Consent" },
          required: false,
          label: { default: "I agree" },
        },
        {
          id: "pictureQ",
          type: TSurveyElementTypeEnum.PictureSelection,
          headline: { default: "Picture Selection" },
          required: false,
          allowMultiple: false,
          choices: [
            { id: "p1", imageUrl: "url1" },
            { id: "p2", imageUrl: "url2" },
          ],
        },
        {
          id: "matrixQ",
          type: TSurveyElementTypeEnum.Matrix,
          headline: { default: "Matrix" },
          required: false,
          rows: [{ id: "r1", label: { default: "Row 1" } }],
          columns: [{ id: "c1", label: { default: "Column 1" } }],
        },
        {
          id: "addressQ",
          type: TSurveyElementTypeEnum.Address,
          headline: { default: "Address" },
          required: false,
          zip: { show: true, required: false, placeholder: { default: "Zip" } },
          city: { show: true, required: false, placeholder: { default: "City" } },
          state: { show: true, required: false, placeholder: { default: "State" } },
          country: { show: true, required: false, placeholder: { default: "Country" } },
          addressLine1: { show: true, required: false, placeholder: { default: "Address Line 1" } },
          addressLine2: { show: true, required: false, placeholder: { default: "Address Line 2" } },
        },
        {
          id: "contactQ",
          type: TSurveyElementTypeEnum.ContactInfo,
          headline: { default: "Contact Info" },
          required: false,
          firstName: { show: true, required: false, placeholder: { default: "First Name" } },
          lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
          email: { show: true, required: false, placeholder: { default: "Email" } },
          phone: { show: true, required: false, placeholder: { default: "Phone" } },
          company: { show: true, required: false, placeholder: { default: "Company" } },
        },
        {
          id: "rankingQ",
          type: TSurveyElementTypeEnum.Ranking,
          headline: { default: "Ranking" },
          required: false,
          choices: [{ id: "r1", label: { default: "Option 1" } }],
        },
      ] as TSurveyElement[],
    },
  ],
  questions: [],
  hiddenFields: { enabled: true, fieldIds: ["plan"] },
  variables: [{ id: "var_score", name: "score", type: "number", value: 0 }],
  createdAt: new Date(),
  updatedAt: new Date(),
  status: "draft",
} as unknown as TSurvey);

export const dateRange: DateRange = {
  from: new Date("2023-01-01"),
  to: new Date("2023-01-31"),
};
