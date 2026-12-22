import { criteriaFor, survey, t } from "./__mocks__/response-table-filters-fixtures";
import type { TFunction } from "i18next";
import {
  EyeOffIcon,
  HashIcon,
  LanguagesIcon,
  PieChartIcon,
  SquareFunctionIcon,
  UserIcon,
} from "lucide-react";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { OptionsType } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { generateElementAndFilterOptions, getFormattedFilters } from "@/app/lib/surveys/surveys";
import { getReservedFieldIcon } from "@/modules/embedded-data/lib/field-display";
import { getElementIcon } from "@/modules/survey/lib/elements";
import type { TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import {
  applicableResponseFilters,
  buildResponseFilterModel,
  filterValueToTableFilter,
  isQuestionFilter,
  normalizeSummaryFilterRow,
  toResponseFilterState,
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

describe("suggested values", () => {
  test("a meta rule suggests the values seen, without limiting what can be typed", () => {
    const seen = generateElementAndFilterOptions({
      survey,
      environmentTags: [],
      attributes: {},
      reservedValues: { utmSource: ["newsletter", "ads"] },
      hiddenFields: {},
      variableValues: {},
      quotas: [],
      t,
    });
    const { properties } = buildResponseFilterModel({
      survey,
      elementOptions: seen.elementOptions,
      elementFilterOptions: seen.elementFilterOptions,
      tagNames: [],
      t,
    });
    const utm = properties.find((item) => item.id === "meta.utmSource");

    expect(utm?.suggestions).toEqual(["newsletter", "ads"]);
    expect(utm?.options).toBeUndefined();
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
      attributes: { plan: ["Pro"] },
      reservedValues: { utmSource: ["newsletter"] },
      hiddenFields: {},
      variableValues: {},
      quotas: [{ id: "quota1", name: "Germany" }],
      t,
    });
    const { properties } = buildResponseFilterModel({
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

describe("shown / not shown (ENG-6951)", () => {
  const { heavyUsers } = SURVEY_FLOW_FIXTURE_IDS.blocks;
  // The fixture hides no matrix column: this copy hides `col_good`, so every target kind is offered.
  const flowSurvey: TSurvey = {
    ...surveyFlowFixture,
    blocks: surveyFlowFixture.blocks.map((block) => ({
      ...block,
      elements: block.elements.map((element) =>
        element.id === "brand_grid" && "columns" in element
          ? {
              ...element,
              columns: element.columns.map((column) =>
                column.id === "col_good" ? { ...column, hidden: true } : column
              ),
            }
          : element
      ),
    })),
  };
  const flowOptions = generateElementAndFilterOptions({
    survey: flowSurvey,
    environmentTags: [],
    attributes: {},
    reservedValues: {},
    hiddenFields: {},
    variableValues: {},
    quotas: [],
    t,
  });
  const flowModel = buildResponseFilterModel({
    survey: flowSurvey,
    elementOptions: flowOptions.elementOptions,
    elementFilterOptions: flowOptions.elementFilterOptions,
    tagNames: [],
    t,
  });
  const flowCriteria = (filters: TTableFilter[]) => {
    const { selectedFilter, dateRange } = toResponseFilterState(filters, flowModel.fields, "UTC");
    return getFormattedFilters(flowSurvey, selectedFilter, dateRange);
  };

  test("offers `is` Shown / Not shown, with help, grouped right under the questions", () => {
    expect(flowModel.properties.find((item) => item.id === "shown.option.fav.apple")).toMatchObject({
      ruleOperators: ["equals"],
      valueType: "enum",
      options: [
        { value: "shown", label: "common.shown" },
        { value: "notShown", label: "workspace.surveys.filter.not_shown" },
      ],
      description: "workspace.surveys.filter.shown_help",
    });
    const groups = [...new Set(flowModel.properties.map((item) => item.group).filter(Boolean))];
    expect(groups.indexOf("workspace.surveys.filter.shown_group")).toBe(
      groups.indexOf("common.elements") + 1
    );
  });

  test("each target kind reaches the `shown` criteria group with its operator", () => {
    expect(
      flowCriteria([
        { property: `shown.block.${heavyUsers}`, operator: "equals", values: ["shown"] },
        { property: "shown.question.apple_reason", operator: "equals", values: ["notShown"] },
        { property: "shown.option.fav.apple", operator: "equals", values: ["notShown"] },
        { property: "shown.row.brand_grid.row_disney", operator: "equals", values: ["shown"] },
        { property: "shown.column.brand_grid.col_good", operator: "equals", values: ["notShown"] },
      ]).shown
    ).toEqual([
      { target: "block", blockId: heavyUsers, op: "shown" },
      { target: "element", elementId: "apple_reason", op: "notShown" },
      { target: "option", elementId: "fav", itemId: "apple", op: "notShown" },
      { target: "row", elementId: "brand_grid", itemId: "row_disney", op: "shown" },
      { target: "column", elementId: "brand_grid", itemId: "col_good", op: "notShown" },
    ]);
  });

  test("any other operator or value is left out rather than sent", () => {
    expect(
      flowCriteria([
        { property: "shown.option.fav.apple", operator: "notEquals", values: ["shown"] },
        { property: "shown.question.apple_reason", operator: "equals", values: ["maybe"] },
      ])
    ).toEqual({});
  });
});
