import type { TFunction } from "i18next";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { generateElementAndFilterOptions, getFormattedFilters } from "@/app/lib/surveys/surveys";
import type { TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import {
  type TSeenValuesSource,
  buildResponseFilterModel,
  toResponseFilterState,
} from "../response-table-filters";

export const t = ((key: string) => key) as unknown as TFunction;

/** A seen-values source that lists nothing, for tests that never open a property. */
export const seenValues: TSeenValuesSource = {
  load: () => Promise.resolve({ options: [], hasMore: false }),
  queryKey: (propertyId, search) => ["seen-values", propertyId, search],
};

export const element = (overrides: Record<string, unknown>) => ({
  headline: { default: String(overrides.id) },
  required: false,
  ...overrides,
});

export const survey = {
  id: "survey1",
  type: "link",
  languages: [
    { language: { code: "en" }, default: true, enabled: true },
    { language: { code: "de" }, default: false, enabled: true },
  ],
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        element({ id: "feedback", type: TSurveyElementTypeEnum.OpenText, inputType: "text" }),
        element({
          id: "plan",
          type: TSurveyElementTypeEnum.MultipleChoiceMulti,
          choices: [
            { id: "c1", label: { default: "Free" } },
            { id: "c2", label: { default: "Pro" } },
          ],
        }),
        element({ id: "nps", type: TSurveyElementTypeEnum.NPS, lowerLabel: {}, upperLabel: {} }),
        element({
          id: "grid",
          type: TSurveyElementTypeEnum.Matrix,
          rows: [
            { id: "r1", label: { default: "Speed" } },
            { id: "r2", label: { default: "Price" } },
          ],
          columns: [
            { id: "k1", label: { default: "Good" } },
            { id: "k2", label: { default: "Bad" } },
          ],
        }),
      ],
    },
  ],
  hiddenFields: { enabled: false, fieldIds: [] },
  variables: [],
  embeddedDataFields: [],
} as unknown as TSurvey;

export const options = generateElementAndFilterOptions({
  survey,
  environmentTags: [{ id: "tag1", name: "vip" }],
  attributeKeys: ["plan"],
  quotas: [{ id: "quota1", name: "Germany" }],
  t,
});

export const model = buildResponseFilterModel({
  seenValues,
  survey,
  elementOptions: options.elementOptions,
  elementFilterOptions: options.elementFilterOptions,
  tagNames: ["vip", "churn risk"],
  t,
});
export const criteriaFor = (filters: TTableFilter[], now = new Date("2026-10-27T12:00:00.000Z")) => {
  const { selectedFilter, dateRange } = toResponseFilterState(filters, model.fields, "UTC", now);
  return getFormattedFilters(survey, selectedFilter, dateRange);
};
