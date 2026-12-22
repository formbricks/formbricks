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
import { getFilterValuesQuery } from "@/modules/ui/components/table-toolbar/lib/filter-values-query";
import type { TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import {
  applicableResponseFilters,
  buildResponseFilterModel,
  filterValueToTableFilter,
  isQuestionFilter,
  normalizeSummaryFilterRow,
  toResponseFilterState,
} from "./response-table-filters";

const t = ((key: string) => key) as unknown as TFunction;

const element = (overrides: Record<string, unknown>) => ({
  headline: { default: String(overrides.id) },
  required: false,
  ...overrides,
});

const survey = {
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

const options = generateElementAndFilterOptions({
  survey,
  environmentTags: [{ id: "tag1", name: "vip" }],
  attributes: { plan: ["Pro", "Free"] },
  reservedValues: {},
  hiddenFields: {},
  variableValues: {},
  quotas: [{ id: "quota1", name: "Germany" }],
  t,
});

const model = buildResponseFilterModel({
  survey,
  elementOptions: options.elementOptions,
  elementFilterOptions: options.elementFilterOptions,
  tagNames: ["vip", "churn risk"],
  t,
});

const property = (id: string) => model.properties.find((item) => item.id === id);
const criteriaFor = (filters: TTableFilter[], now = new Date("2026-10-27T12:00:00.000Z")) => {
  const { selectedFilter, dateRange } = toResponseFilterState(filters, model.fields, "UTC", now);
  return getFormattedFilters(survey, selectedFilter, dateRange);
};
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
    const property = (model: ReturnType<typeof withDistributions>) => {
      const found = model.properties.find((item) => item.id === "distribution");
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
    const before = getFilterValuesQuery(property(beforeData), "");
    const after = getFilterValuesQuery(property(withDistributions(survey)), "");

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
