import type { TFunction } from "i18next";
import { HUB_EMOTION_VALUES, HUB_SENTIMENT_VALUES } from "@formbricks/types/feedback-source";
import type { TV3DashboardFilterFields } from "@/app/api/v3/dashboards/lib/resources";
import {
  FILTER_FIELD_GROUP,
  type TTopicFilterField,
  getFilterFieldOptions,
} from "@/modules/ee/analysis/charts/lib/filter-conditions";
import type { TChartDateRangeInput } from "@/modules/ee/analysis/lib/api-client";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import type { TEmbeddedChartField } from "@/modules/ee/analysis/lib/field-catalog";
import {
  EMOTIONS_DIMENSION_ID,
  LANGUAGE_DIMENSION_ID,
  SENTIMENT_DIMENSION_ID,
  VALUE_BAND_DIMENSION_ID,
  VALUE_BAND_VALUES,
  getTranslatedDimensionValueLabel,
} from "@/modules/ee/analysis/lib/schema-definition";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type {
  TAvailableValues,
  TFilterOption,
  TFilterProperty,
  TRuleOperator,
  TTableFilter,
  TTableFilterOperator,
} from "@/modules/ui/components/table-toolbar/lib/types";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import { getDashboardFieldAvailableValues, getDashboardFieldValueProperty } from "./dashboard-filter-values";
import {
  NO_VALUE_PICK,
  type TDashboardFilterOperator,
  type TLockedDashboardFilter,
  type TOpenDashboardFilter,
  dashboardFilterTakesSeveralValues,
  dashboardFilterTakesValues,
  getDashboardFilterField,
  getDashboardFilterOperators,
  getMultiLabelValues,
  isListDashboardFilter,
} from "./dashboard-filters";

/**
 * A dashboard's filters in the table toolbar's terms (ADR 0015), so the Filter menu, Advanced filter and
 * the chips of the responses page work the same here. The properties are the dimensions of the charts'
 * datasets and their embedded-data keys. A field whose values are a fixed set the app already knows
 * (sentiment, value band) is a quick filter in the Filter menu; every other field, whose values would have
 * to be looked up in the data, is filtered in Advanced filter, which lists them when a rule on the field is
 * written. On a field that holds one of a list of values (a list filter, `isListDashboardFilter`) "is" /
 * "is not" take one value or several (`multiValueEquals`), so a rule holds every value a quick filter
 * would; such a list also offers "(no value)" (`NO_VALUE_PICK`). A multi-label field (emotions) picks
 * several of its labels with "contains any of" / "contains none of" (`multiValueContains`). Every field can
 * be "is set" / "is not set". A fixed-option field greys the options the charts do not have
 * (`availableValues`).
 */

/** The sentiment score runs from -1 (negative) to 1 (positive): its typed value says so. */
const SENTIMENT_SCORE_FIELD = "FeedbackRecords.sentimentScore";

/**
 * The typed fields AI enrichment fills together with the sentiment label. Without a sentiment on the
 * dashboard's records none of them has a value either, so each is listed disabled beside Sentiment, with
 * its hint. Emotions, filled with it too, is a multi-label field and gets the same (`labelAvailability`).
 */
const ENRICHED_WITH_SENTIMENT: ReadonlySet<string> = new Set([SENTIMENT_SCORE_FIELD]);

/** The values of a field that has a fixed set of them, as the toolbar lists them; `undefined` for any other. */
const getFixedValueOptions = (field: string, t: TFunction): TFilterOption[] | undefined => {
  const translated = (values: readonly string[]) =>
    values.map((value) => ({ value, label: getTranslatedDimensionValueLabel(field, value, t) ?? value }));
  if (field === SENTIMENT_DIMENSION_ID) return translated(HUB_SENTIMENT_VALUES);
  if (field === VALUE_BAND_DIMENSION_ID) return translated(VALUE_BAND_VALUES);
  if (field === EMOTIONS_DIMENSION_ID) return translated(HUB_EMOTION_VALUES);
  if (getDashboardFilterField(field)?.type === "boolean") {
    return [
      { value: "true", label: t("common.yes") },
      { value: "false", label: t("common.no") },
    ];
  }
  return undefined;
};

/**
 * The empty option depends on the field. A record without a language was answered in its survey's default
 * language (transform.ts stores none then), so for Language it reads "Default".
 */
const noValueOptionOf = (field: string, t: TFunction): TFilterOption => ({
  value: NO_VALUE_PICK,
  label: noValueLabelOf(field, t),
});

const noValueLabelOf = (field: string, t: TFunction): string => {
  if (field === LANGUAGE_DIMENSION_ID) return t("workspace.analysis.dashboards.filter_no_value_language");
  // A record or response without a current topic is Unclassified, as the charts name that group.
  if (isTopicDimensionId(field)) return t("workspace.analysis.charts.topic_value_unclassified");
  return t("workspace.analysis.charts.no_value");
};

/** How the toolbar takes a catalog field's values: a number, a day, or text. */
const TOOLBAR_VALUE_TYPE: Partial<Record<string, TFilterProperty["valueType"]>> = {
  number: "number",
  time: "date",
};

/** The groups of the filter field options a dashboard filters by: not measures, not answer rules. */
const TOOLBAR_FIELD_GROUPS: ReadonlySet<string> = new Set([
  FILTER_FIELD_GROUP.dimensions,
  FILTER_FIELD_GROUP.topics,
  FILTER_FIELD_GROUP.embeddedData,
]);

/** The fields whose values are a fixed set: quick filters of the Filter menu. */
const QUICK_FIELDS: ReadonlySet<string> = new Set([SENTIMENT_DIMENSION_ID, VALUE_BAND_DIMENSION_ID]);

const isQuickField = (field: string): boolean => QUICK_FIELDS.has(field);

/**
 * The kinds of field a dashboard filters by, each with its own operators: a fixed set of options
 * (sentiment, value band), a set of labels from a fixed list (emotions), yes/no, values looked up in the
 * data (source, language, embedded data…), an embedded-data key that is a number on the dashboard (its
 * values looked up for is / is not, compared as a number otherwise), free text (response text, user id), a
 * number, and a date.
 */
type TFieldKind = "fixed" | "labels" | "boolean" | "list" | "numberList" | "text" | "number" | "time";

/**
 * The operators each kind offers, in the order the toolbar lists them. "is" / "is not" on a field with a
 * value list take one value or several (any of / none of); on free text, one typed value.
 */
const KIND_OPERATORS: Record<TFieldKind, readonly TDashboardFilterOperator[]> = {
  fixed: ["equals", "notEquals", "set", "notSet"],
  labels: ["contains", "notContains", "set", "notSet"],
  boolean: ["equals", "set", "notSet"],
  list: ["equals", "notEquals", "contains", "notContains", "set", "notSet"],
  numberList: ["equals", "notEquals", "gt", "gte", "lt", "lte", "set", "notSet"],
  text: ["contains", "notContains", "equals", "notEquals", "set", "notSet"],
  number: ["equals", "notEquals", "gt", "gte", "lt", "lte", "set", "notSet"],
  time: ["lt", "gt", "set", "notSet"],
};

const fieldKindOf = (field: string, numeric: boolean): TFieldKind | undefined => {
  const definition = getDashboardFilterField(field);
  if (!definition) return undefined;
  if (numeric && isEmbeddedMemberName(field)) return "numberList";
  if (isQuickField(field)) return "fixed";
  if (getMultiLabelValues(field)) return "labels";
  if (definition.type === "boolean" || definition.type === "time" || definition.type === "number") {
    return definition.type;
  }
  return isListDashboardFilter({ field, operator: "equals" }) ? "list" : "text";
};

const RULE_OPERATOR: Record<TDashboardFilterOperator, TRuleOperator> = {
  equals: "equals",
  notEquals: "notEquals",
  contains: "contains",
  notContains: "doesNotContain",
  gt: "greaterThan",
  gte: "greaterEqual",
  lt: "lessThan",
  lte: "lessEqual",
  set: "isSet",
  notSet: "isNotSet",
};

/** A time field is compared with the toolbar's date operators: after and before, set and not set. */
const TIME_RULE_OPERATOR: Partial<Record<TDashboardFilterOperator, TRuleOperator>> = {
  gt: "isAfter",
  lt: "isBefore",
  set: "isSet",
  notSet: "isNotSet",
};

const toRuleOperator = (field: string, operator: TDashboardFilterOperator): TRuleOperator | undefined =>
  getDashboardFilterField(field)?.type === "time" ? TIME_RULE_OPERATOR[operator] : RULE_OPERATOR[operator];

const fromRuleOperator = (operator: TTableFilterOperator): TDashboardFilterOperator | undefined => {
  if (operator === "in") return "equals";
  if (operator === "isAfter") return "gt";
  if (operator === "isBefore") return "lt";
  return (Object.entries(RULE_OPERATOR).find(([, rule]) => rule === operator)?.[0] ?? undefined) as
    | TDashboardFilterOperator
    | undefined;
};

/**
 * The toolbar rule operators a field offers: its kind's, as far as the field allows them. `numeric` says an
 * embedded-data key is a number on the dashboard (`TV3DashboardFilterFields` `type`).
 */
export const getToolbarRuleOperators = (field: string, numeric = false): TRuleOperator[] => {
  const kind = fieldKindOf(field, numeric);
  if (!kind) return [];
  const allowed = getDashboardFilterOperators(field);
  return KIND_OPERATORS[kind].flatMap((operator) => {
    const rule = allowed.includes(operator) ? toRuleOperator(field, operator) : undefined;
    return rule ? [rule] : [];
  });
};

/** A dashboard's locked filters as the filters a person states: field, operator and values. */
export const toStatedFilters = (filters: readonly TLockedDashboardFilter[]): TDashboardFilterState[] =>
  filters.map(({ field, operator, values }) => ({ field, operator, values: [...values] }));

/**
 * The filters as the toolbar holds them: equals on a quick field is its quick filter, a list field's
 * equals and not-equals and a multi-label field's contains and not-contains keep every value, `set` /
 * `notSet` hold none and any other filter its one value.
 * One it cannot show (an operator it has no name for) is left out.
 */
export const toToolbarFilters = (filters: readonly TDashboardFilterState[]): TTableFilter[] =>
  filters.flatMap<TTableFilter>((filter) => {
    const takesValues = dashboardFilterTakesValues(filter.operator);
    if (takesValues && filter.values.length === 0) return [];
    if (filter.operator === "equals" && isQuickField(filter.field)) {
      return [{ property: filter.field, operator: "in" as const, values: [...filter.values] }];
    }
    const operator = toRuleOperator(filter.field, filter.operator);
    if (!operator) return [];
    let values: string[] = [];
    if (takesValues) {
      values = dashboardFilterTakesSeveralValues(filter) ? [...filter.values] : [filter.values[0]];
    }
    return [{ property: filter.field, operator, values }];
  });

/**
 * An Open filter as its chip holds it: its operator as a rule, with whatever values it applies, none being
 * All. Every operator has a name here, so a filter that narrows the charts always shows.
 */
export const toOpenToolbarFilter = (
  { field, operator }: Pick<TOpenDashboardFilter, "field" | "operator">,
  values: readonly string[]
): TTableFilter & { operator: TRuleOperator } => ({
  property: field,
  operator: toRuleOperator(field, operator) ?? RULE_OPERATOR[operator],
  values: [...values],
});

/**
 * The property an Open filter's chip picks its values from, held to the one operator the editor pinned.
 * `properties` are those of every field the filters name; one that is not among them (its topics are gone)
 * takes a typed value under the filter's own name.
 */
export const toOpenFilterProperty = (
  filter: TOpenDashboardFilter,
  properties: readonly TFilterProperty[]
): TFilterProperty => ({
  ...(properties.find((property) => property.id === filter.field) ?? {
    id: filter.field,
    label: filter.label,
    valueType: "string" as const,
  }),
  ruleOperators: [toOpenToolbarFilter(filter, []).operator],
});

/** Whether an Open filter's values are ticked in a list: "is" and "is not", any other is typed. */
const picksFromList = ({ operator }: Pick<TOpenDashboardFilter, "operator">): boolean =>
  operator === "equals" || operator === "notEquals";

/**
 * The embedded-data keys only an Open filter offers this person: pinned, but not listed for them (a
 * Dashboard Viewer is told of the keys the charts group by). Named by the filter's own label.
 */
export const pinnedOnlyFields = (
  openFilters: readonly TOpenDashboardFilter[],
  listed: readonly TEmbeddedChartField[]
): (TEmbeddedChartField & Pick<TOpenDashboardFilter, "operator">)[] => {
  const known = new Set(listed.map(({ name }) => name));
  const byField = new Map<string, TOpenDashboardFilter>();
  for (const filter of openFilters) {
    if (!isEmbeddedMemberName(filter.field) || known.has(filter.field)) continue;
    const first = byField.get(filter.field);
    // A key pinned twice is listed with the filter whose values are picked from a list.
    if (!first || (!picksFromList(first) && picksFromList(filter))) byField.set(filter.field, filter);
  }
  return [...byField.values()].map(({ field, label, operator }) => ({ name: field, key: label, operator }));
};

/** The fields a dashboard's filters can use, as `GET …/filter-fields` lists them. */
export type TDashboardFilterFields = {
  embeddedFields: TEmbeddedChartField[];
  /** The embedded-data keys that are numbers on this dashboard, by member. */
  numericFields: ReadonlySet<string>;
  /** The topic fields, listed when a chart's dataset has an active taxonomy (ENG-6990). */
  topicFields: TTopicFilterField[];
};

export const toFilterFields = (data: TV3DashboardFilterFields): TDashboardFilterFields => ({
  // A label equal to the key carries no rename; keep it off so the key stays the fallback.
  embeddedFields: data.fields.map(({ name, key, label }) => ({
    name,
    key,
    ...(label && label !== key ? { label } : {}),
  })),
  numericFields: new Set(data.fields.flatMap(({ name, type }) => (type === "number" ? [name] : []))),
  topicFields: data.topicFields.map(({ name }) => ({ name })),
});

/** The operators that compare an embedded-data key as a number. */
const NUMBER_OPERATORS: readonly TDashboardFilterOperator[] = ["gt", "gte", "lt", "lte"];

/** The fields the filter bar names: those anyone may filter by, and the keys only an Open filter offers. */
export const withPinnedFields = (
  { embeddedFields, numericFields, topicFields }: TDashboardFilterFields,
  pinnedOnly: ReturnType<typeof pinnedOnlyFields>
) => {
  const namesWith = (operators: readonly TDashboardFilterOperator[]): string[] =>
    pinnedOnly.filter(({ operator }) => operators.includes(operator)).map(({ name }) => name);
  return {
    embeddedFields: [...embeddedFields, ...pinnedOnly],
    topicFields,
    numericFields: new Set([...numericFields, ...namesWith(NUMBER_OPERATORS)]),
    notEqualsFields: new Set(namesWith(["notEquals"])),
  };
};

/** The toolbar's filters as the dashboard takes them. One with an operator it has no name for is left out. */
export const fromToolbarFilters = (filters: readonly TTableFilter[]): TDashboardFilterState[] =>
  filters.flatMap((filter) => {
    const operator = fromRuleOperator(filter.operator);
    if (!operator) return [];
    if (!dashboardFilterTakesValues(operator)) return [{ field: filter.property, operator, values: [] }];
    const values = dashboardFilterTakesSeveralValues({ field: filter.property, operator })
      ? [...filter.values]
      : filter.values.slice(0, 1);
    return values.length > 0 ? [{ field: filter.property, operator, values }] : [];
  });

/**
 * The filters a field's value list is narrowed by: every one but the field's own several-value filters
 * and its set / not set, so more of its values can be chosen, and the ones a "none of" rule leaves out
 * stay there to untick.
 */
const otherFiltersOf = (field: string, filters: readonly TDashboardFilterState[]): TDashboardFilterState[] =>
  filters.filter(
    (filter) =>
      !(
        filter.field === field &&
        (dashboardFilterTakesSeveralValues(filter) || !dashboardFilterTakesValues(filter.operator))
      )
  );

type TPropertyScope = Readonly<{
  t: TFunction;
  dashboardId: string;
  viewAs?: string | null;
  filters: readonly TDashboardFilterState[];
  dateRange: TChartDateRangeInput | null;
}>;

/**
 * Whether a field enriched with sentiment has values, asked of the sentiment list itself: without a
 * sentiment on the dashboard's records it has none either, so it is listed disabled with Sentiment's hint.
 * The field's own filters are left out of the lookup, so they never disable the field they are on.
 */
const sentimentAvailability = (
  field: string,
  { t, dashboardId, viewAs, filters, dateRange }: TPropertyScope
) =>
  getDashboardFieldAvailableValues({
    dashboardId,
    viewAs,
    dateRange,
    field: SENTIMENT_DIMENSION_ID,
    otherFilters: otherFiltersOf(SENTIMENT_DIMENSION_ID, otherFiltersOf(field, filters)),
    emptyHint: t("workspace.analysis.dashboards.filter_no_sentiment_yet"),
    narrowedHint: t("workspace.analysis.dashboards.filter_no_values_in_view"),
  });

/**
 * A multi-label field's availability: disabled, with the sentiment hint, while no record has a sentiment;
 * otherwise every label is offered. The lookup returns sentiment values, so they are not passed on as the
 * labels that occur, which would grey every label; it is cached apart from Sentiment's for that reason.
 */
const labelAvailability = (
  field: string,
  labels: readonly string[],
  scope: TPropertyScope
): TAvailableValues => {
  const sentiment = sentimentAvailability(field, scope);
  return {
    ...sentiment,
    queryKey: [...sentiment.queryKey, field],
    load: async (signal) => {
      const result = await sentiment.load(signal);
      return result.values.length > 0 ? { values: [...labels] } : result;
    },
  };
};

/** A field with a fixed set of values, picked from them; a multi-label field picks several labels. */
const fixedValueProperty = (
  field: string,
  fixed: TFilterOption[],
  noValueOption: TFilterOption,
  scope: TPropertyScope
): Pick<
  TFilterProperty,
  "valueType" | "options" | "quick" | "multiValueEquals" | "multiValueContains" | "availableValues"
> => {
  const { t, dashboardId, viewAs, filters, dateRange } = scope;
  const labels = getMultiLabelValues(field);
  if (labels) {
    return {
      valueType: "enum",
      options: fixed,
      multiValueContains: true,
      availableValues: labelAvailability(field, labels, scope),
    };
  }
  return {
    valueType: "enum",
    options: [noValueOption, ...fixed],
    quick: isQuickField(field),
    multiValueEquals: true,
    availableValues: getDashboardFieldAvailableValues({
      dashboardId,
      viewAs,
      field,
      otherFilters: otherFiltersOf(field, filters),
      dateRange,
      emptyHint:
        field === SENTIMENT_DIMENSION_ID
          ? t("workspace.analysis.dashboards.filter_no_sentiment_yet")
          : t("workspace.analysis.dashboards.filter_no_values_yet"),
      narrowedHint: t("workspace.analysis.dashboards.filter_no_values_in_view"),
    }),
  };
};

/**
 * An embedded-data key is named as collected, so it can read like a dimension ("Channel"). Where its label
 * is also another property's, the Filter menu lists it as "Channel · Embedded data", so the two read apart;
 * its chip keeps the plain key, and every other label is kept.
 */
export const disambiguateEmbeddedLabels = (
  properties: readonly TFilterProperty[],
  isEmbedded: (property: TFilterProperty) => boolean,
  embeddedLabel: (label: string) => string
): TFilterProperty[] => {
  const counts = new Map<string, number>();
  for (const { label } of properties) {
    const key = label.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return properties.map((property) =>
    isEmbedded(property) && (counts.get(property.label.trim().toLowerCase()) ?? 0) > 1
      ? { ...property, label: embeddedLabel(property.label), chipLabel: property.label }
      : property
  );
};

/**
 * The toolbar's properties for a dashboard: every dimension of the catalog and every embedded-data key of
 * its datasets a person can filter by. A field with a fixed set of values is a quick filter and picks from
 * them in Advanced filter too (a multi-label field only there); a categorical field lists the values the
 * charts let through there, and the rest take a typed value. An embedded-data key that is a number on the
 * dashboard (`numericFields`) also compares with > / ≥ / < / ≤, on a typed number. An embedded-data key whose label is also a
 * dimension's is told apart (`disambiguateEmbeddedLabels`).
 */
export const buildToolbarProperties = ({
  t,
  embeddedFields,
  topicFields = [],
  numericFields = new Set(),
  notEqualsFields = new Set(),
  dashboardId,
  viewAs,
  filters,
  dateRange,
}: TPropertyScope &
  Readonly<{
    embeddedFields: readonly TEmbeddedChartField[];
    /**
     * The topic fields of the dashboard's datasets (`GET …/filter-fields`, ENG-6990); none when no chart's
     * dataset has an active taxonomy. A response topic offers only is / is not set / is set.
     */
    topicFields?: readonly TTopicFilterField[];
    /** The embedded-data keys that are numbers on this dashboard, by member. */
    numericFields?: ReadonlySet<string>;
    /** The keys whose values are listed for "is not", the one operator this person may name them with. */
    notEqualsFields?: ReadonlySet<string>;
  }>): TFilterProperty[] => {
  const propertyScope: TPropertyScope = { t, dashboardId, viewAs, filters, dateRange };
  const properties = getFilterFieldOptions(t, {
    embeddedFields: [...embeddedFields],
    answerQuestions: [],
    topicFields,
  })
    .filter((group) => TOOLBAR_FIELD_GROUPS.has(String(group.value)))
    .flatMap((group) =>
      (group.options ?? []).flatMap<TFilterProperty>((option) => {
        const field = String(option.value);
        const definition = getDashboardFilterField(field);
        const numeric = numericFields.has(field);
        const ruleOperators = getToolbarRuleOperators(field, numeric);
        if (!definition || ruleOperators.length === 0) return [];
        const shared = { id: field, label: option.label, group: group.label, ruleOperators };
        const noValueOption = noValueOptionOf(field, t);

        const fixed = getFixedValueOptions(field, t);
        if (fixed) return [{ ...shared, ...fixedValueProperty(field, fixed, noValueOption, propertyScope) }];
        if (isListDashboardFilter({ field, operator: "equals" })) {
          const scope = {
            dashboardId,
            viewAs,
            field,
            ...(notEqualsFields.has(field) ? { operator: "notEquals" as const } : {}),
            otherFilters: otherFiltersOf(field, filters),
            dateRange,
          };
          return [
            {
              ...getDashboardFieldValueProperty({ ...scope, label: option.label, noValueOption }),
              ...shared,
              multiValueEquals: true,
              // A numeric key picks is / is not from its values, and takes a typed number for > and <.
              ...(numeric ? { valueType: "number" as const } : {}),
            },
          ];
        }
        const valueType = TOOLBAR_VALUE_TYPE[definition.type] ?? "string";
        if (ENRICHED_WITH_SENTIMENT.has(field)) {
          // This property has no values of its own to grey, only the menu's disabled state reads it.
          return [
            {
              ...shared,
              valueType,
              availableValues: sentimentAvailability(field, propertyScope),
              ...(field === SENTIMENT_SCORE_FIELD
                ? { placeholder: t("workspace.analysis.dashboards.filter_sentiment_score_placeholder") }
                : {}),
            },
          ];
        }
        return [{ ...shared, valueType }];
      })
    );
  const embedded = new Set(embeddedFields.map(({ name }) => name));
  return disambiguateEmbeddedLabels(
    properties,
    (property) => embedded.has(property.id),
    (label) => t("workspace.analysis.dashboards.filter_embedded_field_label", { field: label })
  );
};
