import type { TFunction } from "i18next";
import {
  EyeIcon,
  EyeOffIcon,
  HashIcon,
  LanguagesIcon,
  type LucideIcon,
  PieChartIcon,
  SendIcon,
  SquareFunctionIcon,
  UserIcon,
} from "lucide-react";
import { type TResponseStatusFilter, ZResponseStatusFilter } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type {
  DateRange,
  FilterValue,
  SelectedFilterValue,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import {
  type ElementFilterOptions,
  type ElementOptions,
  OptionsType,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { type TShownFilterTarget, getShownFilterTargets } from "@/app/lib/surveys/shown-filter-targets";
import { DATE_RANGE_PRESETS } from "@/lib/date-ranges";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getReservedFieldIcon } from "@/modules/embedded-data/lib/field-display";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { getElementIcon } from "@/modules/survey/lib/elements";
import { resolveDateFilterBounds } from "@/modules/ui/components/table-toolbar/lib/date-filter";
import type {
  TFilterOption,
  TFilterOptionsPage,
  TFilterProperty,
  TFilterValueType,
  TRuleOperator,
  TTableFilter,
} from "@/modules/ui/components/table-toolbar/lib/types";

// Responses keep their filter in the page URL like every other table (ADR 0015), shared by the
// Responses and Summary tabs. The response filter pipeline underneath stays as it was: these helpers
// translate table filters to the `SelectedFilterValue` / `DateRange` pair `getFormattedFilters` reads,
// and back, so the server query, the download and the Summary's click-to-filter are unchanged.
//
// Property ids follow the v3 syntax: `status`, `createdAt`, `tag`, `language`, `distribution` (the quick
// filters, ENG-6703, ENG-8347), then `question.<id>`, `question.<id>.<rowId or form field id>`,
// `attribute.<key>`, `hiddenField.<key>`, `variable.<key>`, `meta.<name>` and `quota.<id>` for Advanced
// filter, and `shown.<kind>.<id>[.<itemId>]` for shown / not shown (ENG-6951).

const STATUS_PROPERTY = "status";
const CREATED_AT_PROPERTY = "createdAt";
const TAG_PROPERTY = "tag";
const LANGUAGE_PROPERTY = "language";
const DISTRIBUTION_PROPERTY = "distribution";

/**
 * Where a property that lists the values its responses hold loads them, one search at a time (ENG-6706):
 * `load` asks the server for one property's values, `queryKey` says where each search is cached.
 */
export type TSeenValuesSource = {
  load: (propertyId: string, search: string, signal?: AbortSignal) => Promise<TFilterOptionsPage>;
  queryKey: (propertyId: string, search: string) => readonly unknown[];
};

/** A distribution of the survey as the filter offers it: rules name its id, chips show its name. */
export type TFilterDistribution = { id: string; name: string };

type TResponseFieldKind =
  | "question"
  | "matrixRow"
  | "attribute"
  | "hiddenField"
  | "variable"
  | "meta"
  | "quota"
  | "shown";

/** What a rule property points at, so a rule can be turned back into the filter row it stands for. */
export type TResponseFilterField = {
  kind: TResponseFieldKind;
  /** The question, attribute key, storage key, catalog name or quota id. */
  id: string;
  label: string;
  elementType?: TSurveyElementTypeEnum;
  /** Matrix rows: the row label the filter row carries. */
  rowLabel?: string;
  /** Shown / not shown: the block, question, option, row or column the rule names. */
  shownTarget?: TShownFilterTarget;
};

export type TResponseFilterModel = {
  properties: TFilterProperty[];
  fields: Map<string, TResponseFilterField>;
};

const PRESENCE_TYPES = new Set<string>([
  TSurveyElementTypeEnum.OpenText,
  TSurveyElementTypeEnum.Address,
  TSurveyElementTypeEnum.ContactInfo,
  TSurveyElementTypeEnum.Ranking,
]);
const EQUALS_TYPES = new Set<string>([TSurveyElementTypeEnum.CTA, TSurveyElementTypeEnum.Consent]);
const SCALE_TYPES = new Set<string>([
  TSurveyElementTypeEnum.NPS,
  TSurveyElementTypeEnum.Rating,
  TSurveyElementTypeEnum.CSAT,
  TSurveyElementTypeEnum.CES,
]);

/** Question operator labels ↔ table operators, for the scale and choice questions. */
const QUESTION_OPERATORS: Record<string, TRuleOperator> = {
  "Includes either": "includesOneOf",
  "Includes all": "includesAllOf",
  "Is equal to": "equals",
  "Is less than": "lessThan",
  "Is more than": "greaterThan",
  Submitted: "isSet",
  Skipped: "isNotSet",
};

/** Typed field (hidden field, variable, meta, form field) and attribute operator labels ↔ table operators. */
const FIELD_OPERATORS: Record<string, TRuleOperator> = {
  Equals: "equals",
  "Not equals": "notEquals",
  Contains: "contains",
  "Does not contain": "doesNotContain",
  "Starts with": "startsWith",
  "Does not start with": "doesNotStartWith",
  "Ends with": "endsWith",
  "Does not end with": "doesNotEndWith",
  "Is greater than": "greaterThan",
  "Is less than": "lessThan",
  "Is before": "isBefore",
  "Is after": "isAfter",
  "Is set": "isSet",
  "Is not set": "isNotSet",
};

const invert = (map: Record<string, TRuleOperator>): Partial<Record<TRuleOperator, string>> =>
  Object.fromEntries(Object.entries(map).map(([label, operator]) => [operator, label]));

const QUESTION_LABELS = invert(QUESTION_OPERATORS);
const FIELD_LABELS = invert(FIELD_OPERATORS);

const toOptions = (values: readonly unknown[]): TFilterOption[] =>
  values
    .map((value) => (typeof value === "string" ? value : getLocalizedValue(value as never, "default")))
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => ({ label: value, value }));

const mapOperators = (labels: readonly unknown[], map: Record<string, TRuleOperator>): TRuleOperator[] => [
  ...new Set(labels.map((label) => map[String(label)]).filter((operator) => operator !== undefined)),
];

const fieldValueType = (dataType: ElementFilterOptions["fieldDataType"]): TFilterValueType => {
  if (dataType === "number") return "number";
  if (dataType === "date") return "date";
  if (dataType === "boolean") return "enum";
  return "string";
};

const questionProperty = (
  id: string,
  label: string,
  elementType: TSurveyElementTypeEnum,
  filterOption: ElementFilterOptions
): TFilterProperty => {
  if (PRESENCE_TYPES.has(elementType)) {
    return { id, label, valueType: "string", ruleOperators: ["isSet", "isNotSet"] };
  }
  const options = toOptions(filterOption.filterComboBoxOptions);
  if (EQUALS_TYPES.has(elementType)) {
    return { id, label, valueType: "enum", options, ruleOperators: ["equals"] };
  }
  if (elementType === TSurveyElementTypeEnum.FormFields) {
    const ruleOperators = mapOperators(filterOption.filterOptions, FIELD_OPERATORS);
    return { id, label, valueType: "string", ruleOperators };
  }
  const ruleOperators = mapOperators(filterOption.filterOptions, QUESTION_OPERATORS);
  if (SCALE_TYPES.has(elementType)) return { id, label, valueType: "number", options, ruleOperators };
  return { id, label, valueType: "enum", options, ruleOperators };
};

const TYPED_KINDS: Partial<
  Record<OptionsType, Exclude<TResponseFieldKind, "question" | "matrixRow" | "shown">>
> = {
  [OptionsType.ATTRIBUTES]: "attribute",
  [OptionsType.HIDDEN_FIELDS]: "hiddenField",
  [OptionsType.VARIABLES]: "variable",
  [OptionsType.META]: "meta",
  [OptionsType.QUOTAS]: "quota",
};

// Literal `t()` calls, so the translation scanner sees every heading.
const groupLabel = (kind: TResponseFieldKind, t: TFunction): string => {
  switch (kind) {
    case "attribute":
      return t("common.attributes");
    case "hiddenField":
      return t("common.hidden_fields");
    case "variable":
      return t("common.variables");
    case "meta":
      return t("common.meta");
    case "quota":
      return t("common.quotas");
    default:
      return t("common.elements");
  }
};

type TModelEntry = { property: TFilterProperty; field?: TResponseFilterField };

/** The icon Advanced filter shows before each field, so questions, contact data and metadata read apart. */
const fieldIcon = (
  kind: Exclude<TResponseFieldKind, "question" | "matrixRow" | "shown">,
  id: string
): LucideIcon => {
  switch (kind) {
    case "attribute":
      return UserIcon;
    case "hiddenField":
      return EyeOffIcon;
    case "variable":
      return SquareFunctionIcon;
    case "meta":
      return getReservedFieldIcon(id);
    case "quota":
      return PieChartIcon;
  }
  throw new Error("Unhandled response field kind", { cause: kind satisfies never });
};

type TBuildContext = {
  t: TFunction;
  filterOptionFor: (
    type: TSurveyElementTypeEnum | OptionsType,
    id: string
  ) => ElementFilterOptions | undefined;
  surveyElements: ReturnType<typeof getElementsFromBlocks>;
  seenValues?: TSeenValuesSource;
};

/** A matrix filters per row: one property for each, keyed by the row's id. */
const matrixRowEntries = (
  id: string,
  label: string,
  filterOption: ElementFilterOptions,
  { t, surveyElements }: TBuildContext
): TModelEntry[] => {
  const element = surveyElements.find((item) => item.id === id);
  if (element?.type !== TSurveyElementTypeEnum.Matrix) return [];
  const columns = toOptions(filterOption.filterComboBoxOptions);
  return element.rows.map((row) => {
    const rowLabel = getLocalizedValue(row.label, "default");
    return {
      property: {
        id: `question.${id}.${row.id}`,
        group: t("common.elements"),
        label: `${label} · ${rowLabel}`,
        icon: getElementIcon(TSurveyElementTypeEnum.Matrix, t),
        valueType: "enum",
        options: columns,
        ruleOperators: ["equals"],
      },
      field: { kind: "matrixRow", id, label, elementType: TSurveyElementTypeEnum.Matrix, rowLabel },
    };
  });
};

const elementEntries = (
  id: string,
  label: string,
  elementType: TSurveyElementTypeEnum,
  context: TBuildContext
): TModelEntry[] => {
  const filterOption = context.filterOptionFor(elementType, id);
  if (!filterOption) return [];
  if (elementType === TSurveyElementTypeEnum.Matrix)
    return matrixRowEntries(id, label, filterOption, context);
  const propertyId = `question.${id}`;
  return [
    {
      property: {
        ...questionProperty(propertyId, label, elementType, filterOption),
        group: context.t("common.elements"),
        icon: getElementIcon(elementType, context.t),
      },
      field: { kind: "question", id, label, elementType },
    },
  ];
};

/**
 * Where a typed field's values come from. Seen values load from the server when the property is opened,
 * so no property ships the values of another (ENG-6706); fixed values (a true/false field's, a quota's)
 * are listed as they are. A free-text field takes any typed value either way.
 */
const fieldValues = (
  propertyId: string,
  filterOption: ElementFilterOptions,
  valueType: TFilterValueType,
  seenValues: TSeenValuesSource | undefined
): Pick<TFilterProperty, "options" | "loadOptions" | "queryKey" | "suggestOnTextRules"> => {
  if (filterOption.listsSeenValues && seenValues) {
    return {
      loadOptions: (search, signal) => seenValues.load(propertyId, search, signal),
      queryKey: (search) => seenValues.queryKey(propertyId, search),
      // A text field's contains / starts with rules suggest the same seen values; typing still counts.
      suggestOnTextRules: valueType === "string",
    };
  }
  const options = toOptions(filterOption.filterComboBoxOptions);
  if (valueType !== "enum" || options.length === 0) return {};
  return { options, loadOptions: () => Promise.resolve({ options, hasMore: false }) };
};

/** Attributes, hidden fields, variables, meta fields and quotas. */
const typedFieldEntries = (
  id: string,
  label: string,
  optionType: OptionsType,
  context: TBuildContext
): TModelEntry[] => {
  const typed = TYPED_KINDS[optionType];
  const filterOption = typed ? context.filterOptionFor(optionType, id) : undefined;
  if (!typed || !filterOption) return [];
  const isEnum = typed === "attribute" || typed === "quota";
  const valueType = isEnum ? "enum" : fieldValueType(filterOption.fieldDataType);
  const ruleOperators: TRuleOperator[] =
    typed === "quota" ? ["equals"] : mapOperators(filterOption.filterOptions, FIELD_OPERATORS);
  const propertyId = `${typed}.${id}`;
  return [
    {
      property: {
        id: propertyId,
        label,
        group: groupLabel(typed, context.t),
        icon: fieldIcon(typed, id),
        valueType,
        ...fieldValues(propertyId, filterOption, valueType, context.seenValues),
        ruleOperators,
      },
      field: { kind: typed, id, label },
    },
  ];
};

const optionEntries = (option: ElementOptions["option"][number], context: TBuildContext): TModelEntry[] => {
  const id = option.id ?? "";
  if (!id) return [];
  const label = option.label ?? id;
  if (option.type === OptionsType.ELEMENTS) {
    return option.elementType ? elementEntries(id, label, option.elementType, context) : [];
  }
  return typedFieldEntries(id, label, option.type, context);
};

/** The two values a shown / not shown rule takes; `is` is its only operator (ENG-6951). */
const SHOWN_VALUES = new Set(["shown", "notShown"]);

/**
 * Shown / not shown properties, one per block, question, option, row or column the survey can keep from
 * a respondent. Only `is`: "is not shown" is not "is not (shown)", because a response with no record is
 * neither, and the help text says so.
 */
const shownEntries = (survey: TSurvey, t: TFunction): TModelEntry[] => {
  const options = [
    { value: "shown", label: t("common.shown") },
    { value: "notShown", label: t("workspace.surveys.filter.not_shown") },
  ];
  return getShownFilterTargets(survey, t).map(({ propertyId, target, label: targetLabel }) => {
    // "Shown or not: …", so the entry and the chosen rule never read like the answer filter for the
    // same question (review of ENG-6951).
    const label = t("workspace.surveys.filter.shown_field_label", { target: targetLabel });
    return {
      property: {
        id: propertyId,
        label,
        group: t("workspace.surveys.filter.shown_group"),
        icon: EyeIcon,
        valueType: "enum",
        options,
        ruleOperators: ["equals"],
        description: t("workspace.surveys.filter.shown_help"),
      },
      field: { kind: "shown", id: propertyId, label, shownTarget: target },
    };
  });
};

const leadingProperties = (t: TFunction): TFilterProperty[] => [
  {
    id: STATUS_PROPERTY,
    label: t("common.status"),
    valueType: "enum",
    quick: true,
    options: [
      { value: "complete", label: t("workspace.surveys.filter.complete_responses") },
      { value: "partial", label: t("workspace.surveys.filter.partial_responses") },
      { value: "lowQuality", label: t("workspace.surveys.filter.low_quality_responses") },
    ],
  },
  {
    id: CREATED_AT_PROPERTY,
    label: t("common.date"),
    valueType: "date",
    quick: true,
    datePresets: DATE_RANGE_PRESETS,
  },
];

/**
 * Tags and language come last: Advanced filter lists its groups in the order properties name them,
 * and a survey's own questions belong at the top. Their quick filters keep their place in the menu.
 */
const trailingProperties = (
  survey: TSurvey,
  tagNames: readonly string[],
  distributions: readonly TFilterDistribution[],
  t: TFunction
): TFilterProperty[] => {
  const tagOptions = tagNames.map((name) => ({ value: name, label: name }));
  const tag: TFilterProperty = {
    id: TAG_PROPERTY,
    label: t("common.tags"),
    icon: HashIcon,
    valueType: "enum",
    quick: true,
    options: tagOptions,
    // Tags arrive after the page does; a tag in a shared link must survive until they have.
    loadOptions: () => Promise.resolve({ options: tagOptions, hasMore: false }),
    ruleOperators: ["equals", "notEquals"],
    group: t("common.other_filters"),
  };
  const distributionOptions = distributions.map(({ id, name }) => ({ value: id, label: name }));
  // Only a link survey has distributions.
  const distribution: TFilterProperty[] =
    survey.type === "link"
      ? [
          {
            id: DISTRIBUTION_PROPERTY,
            label: t("common.distribution"),
            icon: SendIcon,
            valueType: "enum",
            quick: true,
            options: distributionOptions,
            // Like tags, the distributions arrive with the filter data, after the page does. Keyed by
            // them, so a list opened while they loaded is cached apart and shows them once they arrive.
            loadOptions: () => Promise.resolve({ options: distributionOptions, hasMore: false }),
            queryKey: (search) => [
              "response-filter-distributions",
              survey.id,
              distributionOptions.map(({ value }) => value),
              search,
            ],
            ruleOperators: ["equals", "notEquals"],
            group: t("common.other_filters"),
          },
        ]
      : [];
  if (!survey.languages?.length) return [tag, ...distribution];
  const codes = survey.languages.map((language) => language.language.code);
  return [
    tag,
    ...distribution,
    {
      id: LANGUAGE_PROPERTY,
      label: t("common.language"),
      icon: LanguagesIcon,
      valueType: "enum",
      quick: true,
      options: codes.map((code) => ({ value: code, label: code })),
      ruleOperators: ["equals", "notEquals"],
      group: t("common.other_filters"),
    },
  ];
};

/** Every filter property the Responses table offers, from the survey and its filter options. */
export const buildResponseFilterModel = ({
  survey,
  elementOptions,
  elementFilterOptions,
  tagNames,
  distributions = [],
  seenValues,
  t,
}: {
  survey: TSurvey;
  elementOptions: readonly ElementOptions[];
  elementFilterOptions: readonly ElementFilterOptions[];
  tagNames: readonly string[];
  distributions?: readonly TFilterDistribution[];
  /** Where attribute, hidden field, variable and meta properties load the values their responses hold. */
  seenValues?: TSeenValuesSource;
  t: TFunction;
}): TResponseFilterModel => {
  const context: TBuildContext = {
    t,
    seenValues,
    filterOptionFor: (type, id) =>
      elementFilterOptions.find((option) => option.type === type && option.id === id),
    surveyElements: getElementsFromBlocks(survey.blocks),
  };
  const groupEntries = (isQuestions: boolean) =>
    elementOptions
      .filter((group) => (group.header === OptionsType.ELEMENTS) === isQuestions)
      .flatMap((group) => group.option.flatMap((option) => optionEntries(option, context)));
  // Shown / not shown sits right under the questions it is about.
  const entries = [...groupEntries(true), ...shownEntries(survey, t), ...groupEntries(false)];
  const fields = new Map<string, TResponseFilterField>();
  for (const { property, field } of entries) {
    if (field) fields.set(property.id, field);
  }
  return {
    properties: [
      ...leadingProperties(t),
      ...entries.map((entry) => entry.property),
      ...trailingProperties(survey, tagNames, distributions, t),
    ],
    fields,
  };
};

const KIND_OPTIONS_TYPE: Record<TResponseFieldKind, OptionsType> = {
  question: OptionsType.ELEMENTS,
  matrixRow: OptionsType.ELEMENTS,
  attribute: OptionsType.ATTRIBUTES,
  hiddenField: OptionsType.HIDDEN_FIELDS,
  variable: OptionsType.VARIABLES,
  meta: OptionsType.META,
  quota: OptionsType.QUOTAS,
  shown: OptionsType.SHOWN,
};

const questionFilterType = (
  field: TResponseFilterField,
  filter: TTableFilter
): FilterValue["filterType"] | null => {
  const type = field.elementType ?? "";
  if (PRESENCE_TYPES.has(type)) {
    if (filter.operator === "isSet") return { filterValue: "is", filterComboBoxValue: "Filled out" };
    if (filter.operator === "isNotSet") return { filterValue: "is", filterComboBoxValue: "Skipped" };
    return null;
  }
  if (EQUALS_TYPES.has(type)) {
    return filter.operator === "equals" ? { filterValue: "is", filterComboBoxValue: filter.values[0] } : null;
  }
  const labels = type === TSurveyElementTypeEnum.FormFields ? FIELD_LABELS : QUESTION_LABELS;
  const label = labels[filter.operator as TRuleOperator];
  if (!label) return null;
  if (filter.operator === "includesOneOf" || filter.operator === "includesAllOf") {
    return { filterValue: label, filterComboBoxValue: [...filter.values] };
  }
  return { filterValue: label, filterComboBoxValue: filter.values[0] };
};

/** One rule as the filter row the response pipeline reads, or null when it cannot be one. */
const ruleToFilterValue = (field: TResponseFilterField, filter: TTableFilter): FilterValue | null => {
  const elementType: FilterValue["elementType"] = {
    type: KIND_OPTIONS_TYPE[field.kind],
    id: field.id,
    label: field.label,
    ...(field.elementType ? { elementType: field.elementType } : {}),
  };

  if (field.kind === "matrixRow") {
    if (filter.operator !== "equals") return null;
    return {
      elementType,
      filterType: { filterValue: field.rowLabel, filterComboBoxValue: filter.values[0] },
    };
  }
  if (field.kind === "question") {
    const filterType = questionFilterType(field, filter);
    return filterType ? { elementType, filterType } : null;
  }
  if (field.kind === "shown") {
    const value = filter.values[0];
    if (filter.operator !== "equals" || !field.shownTarget || !SHOWN_VALUES.has(value)) return null;
    return {
      elementType,
      filterType: { filterValue: "is", filterComboBoxValue: value },
      shownTarget: field.shownTarget,
    };
  }
  if (field.kind === "quota") {
    if (filter.operator !== "equals") return null;
    return { elementType, filterType: { filterValue: "Status", filterComboBoxValue: filter.values[0] } };
  }
  const label = FIELD_LABELS[filter.operator as TRuleOperator];
  if (!label) return null;
  return { elementType, filterType: { filterValue: label, filterComboBoxValue: filter.values[0] } };
};

const tagFilterValue = (name: string, applied: boolean): FilterValue => ({
  elementType: { type: OptionsType.TAGS, id: name, label: name },
  filterType: { filterValue: "is", filterComboBoxValue: applied ? "Applied" : "Not applied" },
});

/**
 * Ticked tags mean "tagged with any of them", like every quick filter; an `is` / `is not` rule names
 * one tag that must, or must not, be on the response.
 */
const tagFilterValues = (filter: TTableFilter): FilterValue[] => {
  if (filter.operator === "in") {
    return [
      {
        elementType: { type: OptionsType.TAGS, id: TAG_PROPERTY, label: "Tags" },
        filterType: { filterValue: "Is any of", filterComboBoxValue: [...filter.values] },
      },
    ];
  }
  if (filter.operator !== "equals" && filter.operator !== "notEquals") return [];
  return filter.values.map((name) => tagFilterValue(name, filter.operator === "equals"));
};

const languageFilterValue = (filter: TTableFilter): FilterValue | null => {
  const elementType = { type: OptionsType.OTHERS, id: LANGUAGE_PROPERTY, label: "Language" };
  if (filter.operator === "in") {
    return { elementType, filterType: { filterValue: "Is any of", filterComboBoxValue: [...filter.values] } };
  }
  const label = FIELD_LABELS[filter.operator as TRuleOperator];
  if (filter.operator !== "equals" && filter.operator !== "notEquals") return null;
  return { elementType, filterType: { filterValue: label, filterComboBoxValue: filter.values[0] } };
};

/** Distribution rules carry distribution ids; `getFormattedFilters` routes this row to its own field. */
const distributionFilterValue = (filter: TTableFilter): FilterValue | null => {
  const elementType = { type: OptionsType.OTHERS, id: DISTRIBUTION_PROPERTY, label: "Distribution" };
  if (filter.operator === "in") {
    return { elementType, filterType: { filterValue: "Is any of", filterComboBoxValue: [...filter.values] } };
  }
  if (filter.operator !== "equals" && filter.operator !== "notEquals") return null;
  const label = FIELD_LABELS[filter.operator];
  return { elementType, filterType: { filterValue: label, filterComboBoxValue: filter.values[0] } };
};

/**
 * The ticked statuses, in the order the filter lists them, so the order they were ticked in never changes
 * the query. Complete and Partial together are every response and narrow nothing, unless Low quality is
 * ticked too: the Analysis export reads that tick as a choice to keep Low quality responses.
 */
const toResponseStatuses = (filters: readonly TTableFilter[]): TResponseStatusFilter[] => {
  const status = filters.find((filter) => filter.property === STATUS_PROPERTY && filter.operator === "in");
  const ticked = new Set(status?.values);
  const narrowsNothing = ticked.has("complete") && ticked.has("partial") && !ticked.has("lowQuality");
  return narrowsNothing ? [] : ZResponseStatusFilter.options.filter((option) => ticked.has(option));
};

const toDateRange = (filters: readonly TTableFilter[], timeZone: string, now: Date): DateRange => {
  const date = filters.find((filter) => filter.property === CREATED_AT_PROPERTY);
  const bounds = date ? resolveDateFilterBounds(date, timeZone, now) : null;
  if (!bounds?.from || !bounds.to) return { from: undefined, to: undefined };
  return { from: bounds.from, to: bounds.to };
};

/**
 * The filters the response pipeline can apply. Rules on one question all apply (a range is two
 * rules), and so do tag rules. Attributes, hidden fields, variables, meta, language and status hold one
 * condition each there, so a second rule on one of those would replace the first while both chips
 * still showed: the last one wins here too, and only it is shown.
 */
export const applicableResponseFilters = (filters: readonly TTableFilter[]): TTableFilter[] => {
  const lastIndex = new Map<string, number>();
  filters.forEach((filter, index) => lastIndex.set(filter.property, index));
  return filters.filter(
    (filter, index) =>
      filter.property === TAG_PROPERTY ||
      filter.property.startsWith("question.") ||
      lastIndex.get(filter.property) === index
  );
};

const asRows = (row: FilterValue | null): FilterValue[] => (row ? [row] : []);

/** Properties that are not fields of the model and make their own pipeline rows. */
const OWN_FILTER_ROWS: Record<string, (filter: TTableFilter) => FilterValue[]> = {
  [TAG_PROPERTY]: tagFilterValues,
  [LANGUAGE_PROPERTY]: (filter) => asRows(languageFilterValue(filter)),
  [DISTRIBUTION_PROPERTY]: (filter) => asRows(distributionFilterValue(filter)),
};

/**
 * The table filters as the response pipeline's filter state. A rule whose property is unknown (a
 * question since deleted) or whose operator the field cannot take is left out rather than sent.
 */
export const toResponseFilterState = (
  filters: readonly TTableFilter[],
  fields: ReadonlyMap<string, TResponseFilterField>,
  timeZone: string,
  now: Date = new Date()
): { selectedFilter: SelectedFilterValue; dateRange: DateRange } => {
  const rows: FilterValue[] = [];
  for (const filter of filters) {
    const ownRows = OWN_FILTER_ROWS[filter.property];
    if (ownRows) {
      rows.push(...ownRows(filter));
      continue;
    }
    const field = fields.get(filter.property);
    const row = field ? ruleToFilterValue(field, filter) : null;
    if (row) rows.push(row);
  }
  return {
    selectedFilter: { filter: rows, responseStatuses: toResponseStatuses(filters) },
    dateRange: toDateRange(filters, timeZone, now),
  };
};

const questionRule = (
  element: FilterValue["elementType"],
  filterType: FilterValue["filterType"]
): TTableFilter | null => {
  const property = `question.${element.id}`;
  const type = element.elementType ?? "";
  const value = filterType.filterComboBoxValue;
  if (PRESENCE_TYPES.has(type)) {
    if (value === "Filled out") return { property, operator: "isSet", values: [] };
    if (value === "Skipped") return { property, operator: "isNotSet", values: [] };
    return null;
  }
  if (EQUALS_TYPES.has(type)) {
    return typeof value === "string" ? { property, operator: "equals", values: [value] } : null;
  }
  const operator = QUESTION_OPERATORS[filterType.filterValue ?? ""];
  if (!operator) return null;
  if (operator === "isSet" || operator === "isNotSet") return { property, operator, values: [] };
  const values = (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
  return values.length > 0 ? { property, operator, values } : null;
};

/**
 * A filter row made outside the toolbar — the Summary's "filter by this answer" links — as the table
 * filter that stands for it. Only question rows are made there; anything else is null.
 */
export const filterValueToTableFilter = (row: FilterValue, survey: TSurvey): TTableFilter | null => {
  const { elementType: element, filterType } = row;
  if (element.type !== OptionsType.ELEMENTS || !element.id) return null;
  if (element.elementType === TSurveyElementTypeEnum.Matrix) {
    const matrix = getElementsFromBlocks(survey.blocks).find((item) => item.id === element.id);
    if (matrix?.type !== TSurveyElementTypeEnum.Matrix) return null;
    const matrixRow = matrix.rows.find(
      (item) => getLocalizedValue(item.label, "default") === filterType.filterValue
    );
    const value = filterType.filterComboBoxValue;
    if (!matrixRow || typeof value !== "string") return null;
    return { property: `question.${element.id}.${matrixRow.id}`, operator: "equals", values: [value] };
  }
  return questionRule(element, filterType);
};

/**
 * The Summary's answer links label their operator in the viewer's language ("Enthält eines von"), and a
 * picture choice as "Bild 2"; the filter model reads the canonical English forms. Maps them back.
 */
export const normalizeSummaryFilterRow = (row: FilterValue, t: TFunction): FilterValue => {
  const operators: Record<string, string> = {
    [t("workspace.surveys.summary.includes_either")]: "Includes either",
    [t("workspace.surveys.summary.includes_all")]: "Includes all",
    [t("workspace.surveys.summary.is_equal_to")]: "Is equal to",
    [t("workspace.surveys.summary.is_less_than")]: "Is less than",
    [t("common.skipped")]: "Skipped",
  };
  const { filterValue, filterComboBoxValue } = row.filterType;
  const isPicture = row.elementType.elementType === TSurveyElementTypeEnum.PictureSelection;
  const toPicture = (value: string) => value.replace(/^\D*(\d+)$/, "Picture $1");
  return {
    ...row,
    filterType: {
      filterValue: (filterValue && operators[filterValue]) ?? filterValue,
      filterComboBoxValue:
        isPicture && Array.isArray(filterComboBoxValue)
          ? filterComboBoxValue.map(toPicture)
          : filterComboBoxValue,
    },
  };
};

/** Whether a table filter belongs to a question, matrix rows included. */
export const isQuestionFilter = (filter: TTableFilter, questionId: string): boolean =>
  filter.property === `question.${questionId}` || filter.property.startsWith(`question.${questionId}.`);
