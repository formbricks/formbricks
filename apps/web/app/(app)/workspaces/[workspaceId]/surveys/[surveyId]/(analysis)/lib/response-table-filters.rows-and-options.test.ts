import { criteriaFor, seenValues, survey, t } from "./__mocks__/response-table-filters-fixtures";
import type { TFunction } from "i18next";
import {
  EyeOffIcon,
  HashIcon,
  LanguagesIcon,
  PieChartIcon,
  SquareFunctionIcon,
  UserIcon,
} from "lucide-react";
import { describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { OptionsType } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { generateElementAndFilterOptions } from "@/app/lib/surveys/surveys";
import { getReservedFieldIcon } from "@/modules/embedded-data/lib/field-display";
import { getElementIcon } from "@/modules/survey/lib/elements";
import type { TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import {
  applicableResponseFilters,
  buildResponseFilterModel,
  filterValueToTableFilter,
  isQuestionFilter,
  normalizeSummaryFilterRow,
} from "./response-table-filters";

describe("isQuestionFilter", () => {
  test("matches a question and its matrix rows, not a question whose id merely starts the same", () => {
    expect(isQuestionFilter({ property: "question.grid", operator: "isSet", values: [] }, "grid")).toBe(true);
    expect(
      isQuestionFilter({ property: "question.grid.r1", operator: "equals", values: ["x"] }, "grid")
    ).toBe(true);
    expect(isQuestionFilter({ property: "question.gridx", operator: "isSet", values: [] }, "grid")).toBe(
      false
    );
  });
});

describe("normalizeSummaryFilterRow", () => {
  const german = ((key: string) =>
    ({
      "workspace.surveys.summary.includes_either": "Enthält eines von",
      "workspace.surveys.summary.is_equal_to": "Ist gleich",
      "common.skipped": "Übersprungen",
    })[key] ?? key) as unknown as TFunction;

  test("maps a translated Summary operator back, so a click filters in every language", () => {
    const row = {
      elementType: {
        type: OptionsType.ELEMENTS,
        id: "plan",
        label: "plan",
        elementType: TSurveyElementTypeEnum.MultipleChoiceMulti,
      },
      filterType: { filterValue: "Enthält eines von", filterComboBoxValue: ["Pro"] },
    };
    expect(filterValueToTableFilter(row, survey)).toBeNull();
    expect(filterValueToTableFilter(normalizeSummaryFilterRow(row, german), survey)).toEqual({
      property: "question.plan",
      operator: "includesOneOf",
      values: ["Pro"],
    });
  });

  test("maps the NPS dismissed link's translated Skipped", () => {
    const row = {
      elementType: {
        type: OptionsType.ELEMENTS,
        id: "nps",
        label: "nps",
        elementType: TSurveyElementTypeEnum.NPS,
      },
      filterType: { filterValue: "Übersprungen", filterComboBoxValue: undefined },
    };
    expect(filterValueToTableFilter(normalizeSummaryFilterRow(row, german), survey)).toEqual({
      property: "question.nps",
      operator: "isNotSet",
      values: [],
    });
  });

  test("maps translated picture names to the option values", () => {
    const row = {
      elementType: {
        type: OptionsType.ELEMENTS,
        id: "pics",
        label: "pics",
        elementType: TSurveyElementTypeEnum.PictureSelection,
      },
      filterType: { filterValue: "Includes all", filterComboBoxValue: ["Bild 2"] },
    };
    expect(normalizeSummaryFilterRow(row, german).filterType.filterComboBoxValue).toEqual(["Picture 2"]);
  });
});

describe("applicableResponseFilters", () => {
  test("rules on one question all stay, so a range applies both bounds", () => {
    const filters: TTableFilter[] = [
      { property: "question.rating", operator: "greaterThan", values: ["1"] },
      { property: "status", operator: "in", values: ["complete"] },
      { property: "question.rating", operator: "lessThan", values: ["5"] },
    ];
    expect(applicableResponseFilters(filters)).toEqual(filters);
  });

  test("a second rule on a single-condition field replaces the first, so the chips show what applies", () => {
    const filters: TTableFilter[] = [
      { property: "meta.utmSource", operator: "equals", values: ["ads"] },
      { property: "meta.utmSource", operator: "equals", values: ["newsletter"] },
    ];
    expect(applicableResponseFilters(filters)).toEqual([filters[1]]);
  });

  test("a range on an NPS question reaches the criteria as two conditions", () => {
    const criteria = criteriaFor([
      { property: "question.nps", operator: "greaterThan", values: ["1"] },
      { property: "question.nps", operator: "lessThan", values: ["5"] },
    ]);
    expect([criteria.data?.nps, ...(criteria.dataAnd ?? []).map((entry) => entry.condition)]).toEqual(
      expect.arrayContaining([
        { op: "greaterThan", value: 1 },
        { op: "lessThan", value: 5 },
      ])
    );
  });

  test("tag rules stack", () => {
    const filters: TTableFilter[] = [
      { property: "tag", operator: "in", values: ["vip"] },
      { property: "tag", operator: "equals", values: ["churn"] },
    ];
    expect(applicableResponseFilters(filters)).toEqual(filters);
  });
});

describe("seen values", () => {
  const buildWithSeenValues = () => {
    const load = vi.fn((propertyId: string, search: string) =>
      Promise.resolve({ options: [{ value: `${propertyId}:${search}`, label: "x" }], hasMore: true })
    );
    const queryKey = vi.fn((propertyId: string, search: string) => ["values", propertyId, search]);
    const seen = generateElementAndFilterOptions({
      survey,
      environmentTags: [],
      attributeKeys: ["plan"],
      quotas: [],
      t,
    });
    const { properties } = buildResponseFilterModel({
      survey,
      elementOptions: seen.elementOptions,
      elementFilterOptions: seen.elementFilterOptions,
      tagNames: [],
      seenValues: { load, queryKey },
      t,
    });
    return { properties, load, queryKey };
  };

  test("a property loads its own values, one search at a time, and nothing for another property", async () => {
    const { properties, load, queryKey } = buildWithSeenValues();
    const utm = properties.find((item) => item.id === "meta.utmSource");

    expect(load).not.toHaveBeenCalled();
    await expect(utm?.loadOptions?.("ne")).resolves.toEqual({
      options: [{ value: "meta.utmSource:ne", label: "x" }],
      hasMore: true,
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("meta.utmSource", "ne", undefined);
    expect(utm?.queryKey?.("ne")).toEqual(["values", "meta.utmSource", "ne"]);
    expect(queryKey).toHaveBeenCalledWith("meta.utmSource", "ne");
    // A text field ships no values of its own, and suggests its seen values on contains / starts with too.
    expect(utm?.options).toBeUndefined();
    expect(utm?.suggestOnTextRules).toBe(true);
  });

  test("attributes load their values the same way", async () => {
    const { properties, load } = buildWithSeenValues();
    const plan = properties.find((item) => item.id === "attribute.plan");

    await plan?.loadOptions?.("");
    expect(load).toHaveBeenCalledWith("attribute.plan", "", undefined);
    expect(plan?.valueType).toBe("enum");
    expect(plan?.suggestOnTextRules).toBe(false);
  });

  test("a number field and the invite ID list no values", () => {
    const { properties } = buildWithSeenValues();

    expect(properties.find((item) => item.id === "meta.durationSeconds")?.loadOptions).toBeUndefined();
    expect(properties.find((item) => item.id === "meta.inviteId")?.loadOptions).toBeUndefined();
  });
});

describe("field icons", () => {
  test("each field shows the icon of its kind, questions the editor's own", () => {
    const withFields = {
      ...survey,
      embeddedFields: [
        {
          field: {
            name: "campaign",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "campaign" },
        },
        {
          field: { name: "score", source: "computed", dataType: "number", defaultValue: null, locked: false },
          link: { storageKey: "score" },
        },
      ],
    } as unknown as TSurvey;
    const seen = generateElementAndFilterOptions({
      survey: withFields,
      environmentTags: [],
      attributeKeys: ["plan"],
      quotas: [{ id: "quota1", name: "Germany" }],
      t,
    });
    const { properties } = buildResponseFilterModel({
      seenValues,
      survey: withFields,
      elementOptions: seen.elementOptions,
      elementFilterOptions: seen.elementFilterOptions,
      tagNames: ["vip"],
      t,
    });
    const iconOf = (id: string) => properties.find((item) => item.id === id)?.icon;

    expect(iconOf("question.nps")).toBe(getElementIcon(TSurveyElementTypeEnum.NPS, t));
    expect(iconOf("question.grid.r1")).toBe(getElementIcon(TSurveyElementTypeEnum.Matrix, t));
    expect(iconOf("attribute.plan")).toBe(UserIcon);
    expect(iconOf("hiddenField.campaign")).toBe(EyeOffIcon);
    expect(iconOf("variable.score")).toBe(SquareFunctionIcon);
    expect(iconOf("meta.utmSource")).toBe(getReservedFieldIcon("utmSource"));
    expect(iconOf("quota.quota1")).toBe(PieChartIcon);
    expect(iconOf("tag")).toBe(HashIcon);
    expect(iconOf("language")).toBe(LanguagesIcon);
  });
});
