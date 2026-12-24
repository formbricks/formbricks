import {
  criteriaFor,
  element as makeElement,
  model,
  options,
  survey,
  t,
} from "./__mocks__/response-table-filters-fixtures";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { OptionsType } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { generateElementAndFilterOptions, getFormattedFilters } from "@/app/lib/surveys/surveys";
import { getFilterValuesQuery } from "@/modules/ui/components/table-toolbar/lib/filter-values-query";
import type { TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import {
  buildResponseFilterModel,
  filterValueToTableFilter,
  toResponseFilterState,
} from "./response-table-filters";

const property = (id: string) => model.properties.find((item) => item.id === id);
const ticked = (values: string[]): TTableFilter[] => [{ property: "status", operator: "in", values }];

describe("buildResponseFilterModel", () => {
  test("offers Status, Date, Tags, Distribution and Language as quick filters and nothing else", () => {
    const quick = model.properties.filter((item) => item.quick).map((item) => item.id);
    expect(quick).toEqual(["status", "createdAt", "tag", "distribution", "language"]);
  });

  test("gives each question the rule operators its type supports", () => {
    expect(property("question.feedback")?.ruleOperators).toEqual(["isSet", "isNotSet"]);
    expect(property("question.plan")?.ruleOperators).toEqual(["includesAllOf", "includesOneOf"]);
    expect(property("question.plan")?.options?.map((option) => option.value)).toEqual(["Free", "Pro"]);
    expect(property("question.nps")?.ruleOperators).toEqual(
      expect.arrayContaining(["equals", "lessThan", "greaterThan", "isSet", "isNotSet", "includesOneOf"])
    );
  });

  test("splits a matrix into one property per row, keyed by row id", () => {
    expect(property("question.grid.r1")).toMatchObject({ ruleOperators: ["equals"], valueType: "enum" });
    expect(property("question.grid.r2")?.options?.map((option) => option.value)).toEqual(["Good", "Bad"]);
  });

  test("adds attributes and quotas, which only the filter data knows about", () => {
    expect(property("attribute.plan")?.ruleOperators).toEqual(["equals", "notEquals"]);
    expect(property("quota.quota1")?.ruleOperators).toEqual(["equals"]);
  });
});

describe("toResponseFilterState → getFormattedFilters", () => {
  test("no filters means no criteria", () => {
    expect(criteriaFor([])).toEqual({});
  });

  test("one ticked status narrows by finished; both mean all responses", () => {
    expect(criteriaFor([{ property: "status", operator: "in", values: ["complete"] }])).toEqual({
      finished: true,
    });
    expect(criteriaFor([{ property: "status", operator: "in", values: ["partial"] }])).toEqual({
      finished: false,
    });
    expect(criteriaFor([{ property: "status", operator: "in", values: ["complete", "partial"] }])).toEqual(
      {}
    );
  });

  test("one ticked Low quality narrows by outcome", () => {
    expect(criteriaFor([{ property: "status", operator: "in", values: ["lowQuality"] }])).toEqual({
      outcome: "lowQuality",
    });
  });

  test("two ticked statuses that narrow the list mean either of them, in a fixed order (ENG-7078)", () => {
    expect(criteriaFor(ticked(["lowQuality", "complete"]))).toEqual({ statuses: ["complete", "lowQuality"] });
    expect(criteriaFor(ticked(["partial", "lowQuality"]))).toEqual({ statuses: ["partial", "lowQuality"] });
  });

  test("all three ticked keep the list, so the Analysis export still sees Low quality ticked", () => {
    expect(criteriaFor(ticked(["complete", "partial", "lowQuality"]))).toEqual({
      statuses: ["complete", "partial", "lowQuality"],
    });
  });

  test("unknown and repeated ticked values are ignored", () => {
    expect(criteriaFor(ticked(["archived"]))).toEqual({});
    expect(criteriaFor(ticked(["complete", "complete", "archived"]))).toEqual({ finished: true });
  });

  test("the pages get no status filter for Complete + Partial, and the list for all three", () => {
    const statusesOf = (values: string[]) =>
      toResponseFilterState(ticked(values), model.fields, "UTC").selectedFilter.responseStatuses;
    expect(statusesOf(["complete", "partial"])).toEqual([]);
    expect(statusesOf(["partial", "lowQuality", "complete"])).toEqual(["complete", "partial", "lowQuality"]);
  });

  test("a date preset resolves to whole days in the reporting time zone at request time", () => {
    const now = new Date("2026-10-27T12:00:00.000Z");
    const filters: TTableFilter[] = [{ property: "createdAt", operator: "preset", values: ["last_7_days"] }];
    const bounds = (timeZone: string) => {
      const { selectedFilter, dateRange } = toResponseFilterState(filters, model.fields, timeZone, now);
      const { min, max } = getFormattedFilters(survey, selectedFilter, dateRange).createdAt ?? {};
      return { min: min?.toISOString(), max: max?.toISOString() };
    };
    // Noon UTC on Oct 27 is already Oct 28 in Auckland (UTC+13), so its seven days end a day later and
    // each starts at that zone's local midnight.
    expect(bounds("UTC")).toEqual({ min: "2026-10-21T00:00:00.000Z", max: "2026-10-27T23:59:59.999Z" });
    expect(bounds("Pacific/Auckland")).toEqual({
      min: "2026-10-21T11:00:00.000Z",
      max: "2026-10-28T10:59:59.999Z",
    });
  });

  test("ticked tags mean any of them; is / is not rules name one tag each", () => {
    expect(
      criteriaFor([
        { property: "tag", operator: "in", values: ["vip", "churn risk"] },
        { property: "tag", operator: "equals", values: ["beta"] },
        { property: "tag", operator: "notEquals", values: ["spam"] },
      ]).tags
    ).toEqual({ applied: ["beta"], notApplied: ["spam"], appliedAny: ["vip", "churn risk"] });
  });

  test("ticked languages become one any-of condition", () => {
    expect(criteriaFor([{ property: "language", operator: "in", values: ["en", "de"] }]).others).toEqual({
      Language: { op: "in", value: ["en", "de"] },
    });
  });

  test("question rules map onto the operators each question type understands", () => {
    expect(
      criteriaFor([
        { property: "question.feedback", operator: "isNotSet", values: [] },
        { property: "question.plan", operator: "includesAllOf", values: ["Free", "Pro"] },
        { property: "question.nps", operator: "greaterThan", values: ["8"] },
        { property: "question.grid.r2", operator: "equals", values: ["Bad"] },
      ]).data
    ).toEqual({
      feedback: { op: "skipped" },
      plan: { op: "includesAll", value: ["Free", "Pro"] },
      nps: { op: "greaterThan", value: 8 },
      grid: { op: "matrix", value: { Price: "Bad" } },
    });
  });

  test("attribute and quota rules reach their criteria groups", () => {
    const criteria = criteriaFor([
      { property: "attribute.plan", operator: "notEquals", values: ["Free"] },
      { property: "quota.quota1", operator: "equals", values: ["Screened in"] },
    ]);
    expect(criteria.contactAttributes).toEqual({ plan: { op: "notEquals", value: "Free" } });
    expect(criteria.quotas).toEqual({ quota1: { op: "screenedIn" } });
  });

  test("a rule on a property the survey no longer has is dropped, not sent", () => {
    expect(criteriaFor([{ property: "question.deleted", operator: "isSet", values: [] }])).toEqual({});
  });
});

describe("filterValueToTableFilter", () => {
  const row = (
    elementType: TSurveyElementTypeEnum,
    id: string,
    filterValue: string,
    combo?: string | string[]
  ) => ({
    elementType: { type: OptionsType.ELEMENTS, id, label: id, elementType },
    filterType: { filterValue, filterComboBoxValue: combo },
  });

  test("turns the Summary's click-to-filter rows into table rules", () => {
    expect(
      filterValueToTableFilter(
        row(TSurveyElementTypeEnum.MultipleChoiceMulti, "plan", "Includes either", ["Pro"]),
        survey
      )
    ).toEqual({ property: "question.plan", operator: "includesOneOf", values: ["Pro"] });
    expect(
      filterValueToTableFilter(row(TSurveyElementTypeEnum.NPS, "nps", "Is equal to", "9"), survey)
    ).toEqual({
      property: "question.nps",
      operator: "equals",
      values: ["9"],
    });
    expect(filterValueToTableFilter(row(TSurveyElementTypeEnum.NPS, "nps", "Submitted"), survey)).toEqual({
      property: "question.nps",
      operator: "isSet",
      values: [],
    });
    expect(
      filterValueToTableFilter(row(TSurveyElementTypeEnum.OpenText, "feedback", "is", "Skipped"), survey)
    ).toEqual({
      property: "question.feedback",
      operator: "isNotSet",
      values: [],
    });
    expect(
      filterValueToTableFilter(row(TSurveyElementTypeEnum.Matrix, "grid", "Speed", "Good"), survey)
    ).toEqual({
      property: "question.grid.r1",
      operator: "equals",
      values: ["Good"],
    });
  });

  test("round-trips: a rule made from a Summary click filters the same as the click did", () => {
    const click = row(TSurveyElementTypeEnum.MultipleChoiceMulti, "plan", "Includes either", ["Free"]);
    const fromClick = getFormattedFilters(
      survey,
      { filter: [click], responseStatuses: [] },
      { from: undefined }
    );
    const rule = filterValueToTableFilter(click, survey)!;
    expect(criteriaFor([rule])).toEqual(fromClick);
  });

  test("ignores rows that are not questions", () => {
    expect(
      filterValueToTableFilter(
        {
          elementType: { type: OptionsType.TAGS, id: "t", label: "t" },
          filterType: { filterValue: "is", filterComboBoxValue: undefined },
        },
        survey
      )
    ).toBeNull();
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

describe("distribution (ENG-8347)", () => {
  const distributions = [
    { id: "clsurveylink000000000000", name: "Survey link" },
    { id: "clnewsletter000000000000", name: "Newsletter" },
  ];
  const withDistributions = (forSurvey: TSurvey) =>
    buildResponseFilterModel({
      survey: forSurvey,
      elementOptions: options.elementOptions,
      elementFilterOptions: options.elementFilterOptions,
      tagNames: [],
      distributions,
      t,
    });
  const distributionCriteria = (filters: TTableFilter[]) => {
    const { selectedFilter, dateRange } = toResponseFilterState(
      filters,
      withDistributions(survey).fields,
      "UTC"
    );
    return getFormattedFilters(survey, selectedFilter, dateRange).distribution;
  };

  test("a link survey offers its distributions by name, as a quick filter among the other filters", () => {
    const distribution = withDistributions(survey).properties.find((item) => item.id === "distribution");

    expect(distribution).toMatchObject({
      label: "common.distribution",
      group: "common.other_filters",
      quick: true,
      valueType: "enum",
      ruleOperators: ["equals", "notEquals"],
      options: [
        { value: "clsurveylink000000000000", label: "Survey link" },
        { value: "clnewsletter000000000000", label: "Newsletter" },
      ],
    });
  });

  test("the value list loaded before the distributions arrive isn't the one shown once they have", async () => {
    const distributionFilter = (filterModel: ReturnType<typeof withDistributions>) => {
      const found = filterModel.properties.find((item) => item.id === "distribution");
      if (!found) throw new Error("no distribution filter");
      return found;
    };
    const beforeData = buildResponseFilterModel({
      survey,
      elementOptions: options.elementOptions,
      elementFilterOptions: options.elementFilterOptions,
      tagNames: [],
      distributions: [],
      t,
    });
    const before = getFilterValuesQuery(distributionFilter(beforeData), "");
    const after = getFilterValuesQuery(distributionFilter(withDistributions(survey)), "");

    // The empty list cached while the filter data loaded must not stand in for the arrived one.
    expect(after.queryKey).not.toEqual(before.queryKey);
    expect((await after.queryFn({ signal: new AbortController().signal })).options).toEqual([
      { value: "clsurveylink000000000000", label: "Survey link" },
      { value: "clnewsletter000000000000", label: "Newsletter" },
    ]);
  });

  test("an app survey has no distribution filter", () => {
    const appModel = withDistributions({ ...survey, type: "app" });

    expect(appModel.properties.some((item) => item.id === "distribution")).toBe(false);
  });

  test("ticked distributions mean any of them, by id", () => {
    expect(
      distributionCriteria([
        {
          property: "distribution",
          operator: "in",
          values: ["clsurveylink000000000000", "clnewsletter000000000000"],
        },
      ])
    ).toEqual({ op: "in", value: ["clsurveylink000000000000", "clnewsletter000000000000"] });
  });

  test("is / is not rules name one distribution", () => {
    expect(
      distributionCriteria([
        { property: "distribution", operator: "equals", values: ["clnewsletter000000000000"] },
      ])
    ).toEqual({ op: "equals", value: "clnewsletter000000000000" });
    expect(
      distributionCriteria([
        { property: "distribution", operator: "notEquals", values: ["clnewsletter000000000000"] },
      ])
    ).toEqual({ op: "notEquals", value: "clnewsletter000000000000" });
  });

  test("never reaches the `others` group, which maps a key straight onto a response column", () => {
    const { selectedFilter, dateRange } = toResponseFilterState(
      [{ property: "distribution", operator: "in", values: ["clnewsletter000000000000"] }],
      withDistributions(survey).fields,
      "UTC"
    );
    expect(getFormattedFilters(survey, selectedFilter, dateRange).others).toBeUndefined();
  });
});

describe("form fields", () => {
  const formSurvey = {
    ...survey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          makeElement({
            id: "form",
            type: TSurveyElementTypeEnum.FormFields,
            fields: [
              { id: "company", label: { default: "Company" }, inputType: "text" },
              { id: "seats", label: { default: "Seats" }, inputType: "number" },
            ],
          }),
        ],
      },
    ],
  } as unknown as TSurvey;
  const { elementOptions, elementFilterOptions } = generateElementAndFilterOptions({
    survey: formSurvey,
    environmentTags: [],
    attributes: {},
    reservedValues: {},
    hiddenFields: {},
    variableValues: {},
    quotas: [],
    t,
  });
  const formModel = buildResponseFilterModel({
    survey: formSurvey,
    elementOptions,
    elementFilterOptions,
    tagNames: [],
    t,
  });
  const criteria = (filters: TTableFilter[]) => {
    const { selectedFilter, dateRange } = toResponseFilterState(filters, formModel.fields, "UTC");
    return getFormattedFilters(formSurvey, selectedFilter, dateRange).data;
  };
  const operatorsOf = (id: string) => formModel.properties.find((item) => item.id === id)?.ruleOperators;

  test("each field is a filter of its own with text operators; a number has no text search", () => {
    expect(operatorsOf("question.form")).toBeUndefined();
    expect(operatorsOf("question.form.company")).toEqual(
      expect.arrayContaining(["equals", "notEquals", "contains", "isSet", "isNotSet"])
    );
    expect(operatorsOf("question.form.seats")).toEqual(["equals", "notEquals", "isSet", "isNotSet"]);
  });

  test("a rule reaches the criteria under the form field path", () => {
    expect(criteria([{ property: "question.form.company", operator: "contains", values: ["Ac"] }])).toEqual({
      "form.company": { op: "contains", value: "Ac" },
    });
    expect(criteria([{ property: "question.form.seats", operator: "equals", values: ["12"] }])).toEqual({
      "form.seats": { op: "equals", value: "12" },
    });
    expect(
      Object.keys(criteria([{ property: "question.form.seats", operator: "isSet", values: [] }]) ?? {})
    ).toEqual(["form.seats"]);
  });
});
