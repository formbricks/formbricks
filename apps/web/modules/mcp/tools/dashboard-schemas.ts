import { z } from "zod";
import {
  MAX_TEXT_BLOCK_DESCRIPTION_LENGTH,
  MAX_TEXT_BLOCK_HEADLINE_LENGTH,
  ZDashboardImageContent,
} from "@formbricks/types/analysis";
import { ZId } from "@formbricks/types/common";
import { refuseLayoutWithoutDashboard } from "@/app/api/v3/charts/lib/duplicate-schemas";
import {
  ZV3ChartData,
  ZV3ChartFieldCatalog,
  ZV3ChartFieldValue,
  ZV3ChartResource,
} from "@/app/api/v3/charts/lib/resources";
import { V3_NAME_MAX_LENGTH, ZV3ChartConfig, ZV3ChartName } from "@/app/api/v3/charts/lib/schemas";
import {
  ZV3DashboardChartData,
  ZV3DashboardFilterFields,
  ZV3DashboardFilterValues,
  ZV3DashboardListItem,
  ZV3DashboardPage,
  ZV3DashboardResource,
  ZV3DashboardWidget,
} from "@/app/api/v3/dashboards/lib/resources";
import {
  MAX_WIDGETS_PER_WRITE,
  ZV3DashboardName,
  ZV3DashboardPageName,
  ZV3WidgetLayoutInput,
  refuseEmptyFiltersWrite,
  refuseEmptyWidgetUpdate,
  refuseInvalidDashboardFilters,
  refuseRepeatedWidgets,
} from "@/app/api/v3/dashboards/lib/schemas";
import { zPostgresText } from "@/lib/utils/postgres-text";
import {
  DASHBOARD_FILTER_OPERATORS,
  MAX_DASHBOARD_FILTERS,
  MAX_DASHBOARD_FILTER_PICK_VALUES,
  MAX_DASHBOARD_FILTER_PICK_VALUE_LENGTH,
  NO_VALUE_PICK,
  type TDashboardFilter,
  ZLockedDashboardFilter,
  ZOpenDashboardFilter,
  dashboardFilterTakesValues,
  lockedValuesProblem,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { LAYOUT_BLOCK_KINDS } from "@/modules/ee/analysis/dashboards/lib/widget-blocks";
import {
  MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH,
  MAX_RESPONSE_TABLE_CURSOR_LENGTH,
  RESPONSE_TABLE_PAGE_SIZE,
} from "@/modules/ee/analysis/lib/response-table/query";
import { ZChartType } from "@/modules/ee/analysis/types/analysis";
import { ZMcpRelativeChartDateRange } from "./chart-date-range";
import { ZMcpCursorListMeta, mcpToolOutput } from "./output-schemas";

/**
 * Input and output schemas for the chart and dashboard tools. Every input is `.strict()`, so an argument
 * a tool does not declare is a loud error rather than a silently discarded one. Outputs are built from
 * the v3 resource schemas rather than restated, so a tool cannot advertise a shape the API stopped
 * sending.
 */

const datasetScope = {
  workspaceId: ZId.describe("Workspace the chart lives in, from list_workspaces."),
  datasetId: ZId.describe(
    "Feedback Dataset the chart reads. A chart reads exactly one, fixed when it is created."
  ),
};

export const ZMcpListChartFieldsInput = z.object(datasetScope).strict();
export type TMcpListChartFieldsInput = z.infer<typeof ZMcpListChartFieldsInput>;

export const ZMcpChartFieldCatalogOutput = mcpToolOutput(ZV3ChartFieldCatalog);

/**
 * Page size for the list tools. Capped below the API's 250 for the reason the other list tools are: an
 * agent pays for every row in its context window.
 */
const listPaging = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Maximum number of items to return. Defaults to 20."),
  cursor: z.string().min(1).optional().describe("Opaque cursor from the previous page's meta.nextCursor."),
  nameContains: z
    .string()
    .trim()
    .min(1)
    .max(V3_NAME_MAX_LENGTH)
    .optional()
    .describe("Only items whose name contains this text, ignoring case."),
};

export const ZMcpListChartsInput = z
  .object({
    workspaceId: ZId.describe("Workspace whose charts to list, from list_workspaces."),
    ...listPaging,
    datasetId: ZId.optional().describe("Only charts reading this Feedback Dataset."),
  })
  .strict();
export type TMcpListChartsInput = z.infer<typeof ZMcpListChartsInput>;

export const ZMcpChartIdInput = z.object({ chartId: ZId.describe("The chart's id.") }).strict();
export type TMcpChartIdInput = z.infer<typeof ZMcpChartIdInput>;

export const ZMcpChartOutput = mcpToolOutput(ZV3ChartResource);
export const ZMcpChartListOutput = mcpToolOutput(z.array(ZV3ChartResource), ZMcpCursorListMeta);

export const ZMcpChartType = ZChartType.describe(
  "Chart type: area, bar, pie, big_number, matrix, response_table or key_drivers. A big_number shows one value, so its grouping is dropped. A response_table lists responses and has a query of its own. key_drivers shows how many points each topic moves NPS or CSAT."
);

export const ZMcpChartQuery = z
  .record(z.string(), z.unknown())
  .describe(
    "The chart query in Cube's query format: measures, dimensions, timeDimensions ({ dimension, granularity?, dateRange? }), filters ({ member, operator, values } or { and: [...] } / { or: [...] }), order, limit. Use only field names from list_chart_fields. No timezone: ranges are read in the organization's time zone. Grouped by time alone, a dateRange may span at most 10,000 buckets of its granularity (about 13 months by the hour); use a coarser granularity for longer ranges. A response_table takes { columns, filters, timeDimensions, sort? } instead: up to 15 columns, each { id, type: 'field', field, label? } (collectedAt, sentiment, emotions, topic or an embedded-data field) or { id, type: 'answer', answerType, questionIds, label } with questions of one type from responseTableQuestions; sort is { columnId, direction } on collectedAt, a number answer or embedded data, newest first without it. key_drivers takes exactly one measure, FeedbackRecords.npsScore or FeedbackRecords.csatScore, and one dimension, FeedbackRecords.responseTopic or FeedbackRecords.responseSubtopic, without granularity, order, limit or offset; config.minimumAnswers (default 30) leaves out topics with fewer answers to the score."
  );

const ZMcpResponseTableCursor = z
  .string()
  .min(1)
  .max(MAX_RESPONSE_TABLE_CURSOR_LENGTH)
  .optional()
  .describe(
    `The next page of a response_table: the last result's table.nextCursor. ${RESPONSE_TABLE_PAGE_SIZE} responses a page.`
  );

/**
 * A date range the read is for. It narrows the chart's own range on collectedAt, the way the dashboard
 * date filter does (ADR-0026).
 */
export const ZMcpChartDateRange = z
  .union([
    z.string().describe("A date preset from list_chart_fields, or 'all-time' to keep the chart's own range."),
    z
      .object({
        from: z.string().describe("First day, YYYY-MM-DD, inclusive."),
        to: z.string().describe("Last day, YYYY-MM-DD, inclusive."),
      })
      .strict(),
    ZMcpRelativeChartDateRange,
  ])
  .optional()
  .describe(
    "Narrows the chart's date range on FeedbackRecords.collectedAt to the days both cover; ranges that do not overlap give no rows. Also takes { last, unit } for a trailing window ending today, which may cover at most 365 days. Read in the organization's time zone."
  );

const ZMcpChartConfig = ZV3ChartConfig.describe(
  "Display settings, separate from the query: e.g. showLegend, stacked (bars, default true), showEmptyValues (default false; on a response_table: also list responses that answer none of its questions), barOrientation (vertical|horizontal), pieDisplay (pie|breakdown), areaDisplay (filled|line), compareWith (big_number only: previousPeriod|samePeriodLastYear, needs a date range), minimumAnswers (key_drivers only: records a Topic needs to show, default 30), colors, axis labels."
);

export const ZMcpPreviewChartInput = z
  .object({
    ...datasetScope,
    type: ZMcpChartType,
    query: ZMcpChartQuery,
    dateRange: ZMcpChartDateRange,
    config: ZMcpChartConfig.optional(),
    cursor: ZMcpResponseTableCursor,
  })
  .strict();
export type TMcpPreviewChartInput = z.infer<typeof ZMcpPreviewChartInput>;

export const ZMcpChartDataOutput = mcpToolOutput(ZV3ChartData);

/**
 * `get_chart_data`'s result: the chart's rows as before, plus `unfilterableFilters` when the read went
 * through a dashboard. Optional, so a client written against the chart-only shape keeps parsing it (S1).
 */
export const ZMcpGetChartDataOutput = mcpToolOutput(
  ZV3ChartData.extend({ unfilterableFilters: ZV3DashboardChartData.shape.unfilterableFilters.optional() })
);

export const ZMcpCreateChartInput = z
  .object({
    ...datasetScope,
    name: ZV3ChartName.describe("Chart name, unique within the workspace."),
    type: ZMcpChartType,
    query: ZMcpChartQuery,
    config: ZMcpChartConfig.optional(),
  })
  .strict();
export type TMcpCreateChartInput = z.infer<typeof ZMcpCreateChartInput>;

export const ZMcpUpdateChartInput = z
  .object({
    chartId: ZId.describe("The chart to edit."),
    name: ZV3ChartName.optional().describe("New name, unique within the workspace."),
    type: ZMcpChartType.optional(),
    query: ZMcpChartQuery.optional(),
    config: ZMcpChartConfig.optional().describe("Replaces the display settings whole."),
  })
  .strict();
export type TMcpUpdateChartInput = z.infer<typeof ZMcpUpdateChartInput>;

/**
 * What a dashboard filter's values are, for an agent. The no-value pick is written out as JSON escapes,
 * since it starts with a control character.
 */
const FILTER_VALUES_DESCRIPTION = `What to compare with: several values for equals/notEquals on a field with a value list (any of — list_dashboard_filter_values lists them), several emotions for contains/notContains on FeedbackRecords.emotions (contains any of / none of; each one of joy, anger, sadness, fear, surprise, disgust), one value otherwise, none for set/notSet. A day (YYYY-MM-DD) on a time field is the whole day in the organization's reporting time zone: gt is after it, lt before it. With equals/notEquals on a field with a value list, "${JSON.stringify(NO_VALUE_PICK).slice(1, -1)}" stands for "no value": equals with it also matches records without a value, notEquals with it only records with one.`;

/** Refuses values that do not suit the operator: some for set/notSet, none for any other operator. */
const refuseValuesNotSuitingOperator = (
  filter: { operator: (typeof DASHBOARD_FILTER_OPERATORS)[number]; values: readonly string[] },
  ctx: z.RefinementCtx
): void => {
  const problem = lockedValuesProblem(filter);
  if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["values"] });
};

/** A filter an agent applies to a dashboard read: any dimension of the charts' datasets, or an embedded-data field. */
const ZMcpDashboardFilter = z
  .object({
    field: z
      .string()
      .min(1)
      .max(255)
      .describe(
        "A dimension from list_chart_fields, or an embedded-data field (FeedbackRecords.ed_…) from list_dashboard_filter_fields."
      ),
    operator: z
      .enum(DASHBOARD_FILTER_OPERATORS)
      .describe(
        "How the field is compared with the values; set and notSet ask whether it has a value at all. gt, gte, lt and lte on an embedded-data field compare it as a number, only where list_dashboard_filter_fields types it number."
      ),
    values: z
      .array(zPostgresText().max(MAX_DASHBOARD_FILTER_PICK_VALUE_LENGTH))
      .max(MAX_DASHBOARD_FILTER_PICK_VALUES)
      .default([])
      .describe(FILTER_VALUES_DESCRIPTION),
  })
  .strict()
  .superRefine(refuseValuesNotSuitingOperator);

const ZMcpDashboardFilters = z.array(ZMcpDashboardFilter).max(MAX_DASHBOARD_FILTERS);
export type TMcpDashboardFilters = z.infer<typeof ZMcpDashboardFilters>;

export const ZMcpGetChartDataInput = z
  .object({
    dashboardId: ZId.optional().describe(
      "Read the chart through this dashboard, as get_dashboard lists its widgets: the dashboard's date range replaces the chart's own and filters apply. Without it the saved chart is read on its own."
    ),
    chartId: ZId.describe("The chart to read: a widget's chartId on that dashboard."),
    dateRange: ZMcpChartDateRange,
    filters: ZMcpDashboardFilters.optional().describe(
      "Filters to apply, each a field, an operator and its values. Each narrows the chart; it never widens it. Needs dashboardId."
    ),
    sort: z
      .object({
        columnId: z
          .string()
          .min(1)
          .max(MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH)
          .describe("A column of the table marked sortable."),
        direction: z.enum(["asc", "desc"]),
      })
      .strict()
      .optional()
      .describe("Order a response_table by this column in place of its saved order, for this read only."),
    cursor: ZMcpResponseTableCursor,
  })
  .strict()
  .refine((input) => input.filters === undefined || input.dashboardId !== undefined, {
    message: "filters need a dashboardId: they narrow the chart as that dashboard shows it.",
    path: ["filters"],
  });
export type TMcpGetChartDataInput = z.infer<typeof ZMcpGetChartDataInput>;

export const ZMcpListDashboardFilterValuesInput = z
  .object({
    dashboardId: ZId.describe("The dashboard whose charts the values are listed for."),
    field: z
      .string()
      .min(1)
      .max(255)
      .describe(
        "A categorical dimension from list_chart_fields (one marked valueLookup, or FeedbackRecords.valueId), a yes/no (boolean) dimension, or an embedded-data field from list_dashboard_filter_fields."
      ),
    operator: z
      .enum(["equals", "notEquals"])
      .default("equals")
      .describe("The comparison the values are for; only equals and notEquals have a list."),
    dateRange: ZMcpChartDateRange,
    filters: ZMcpDashboardFilters.optional().describe(
      "Filters already applied: they narrow the list, as they narrow the charts."
    ),
    search: z
      .string()
      .trim()
      .min(1)
      .max(V3_NAME_MAX_LENGTH)
      .optional()
      .describe("Only values containing this text, ignoring case. Use it when hasMore is true."),
  })
  .strict();
export type TMcpListDashboardFilterValuesInput = z.infer<typeof ZMcpListDashboardFilterValuesInput>;

export const ZMcpDashboardFilterValuesOutput = mcpToolOutput(ZV3DashboardFilterValues);

export const ZMcpDashboardFilterFieldsOutput = mcpToolOutput(ZV3DashboardFilterFields);

export const ZMcpListChartFieldValuesInput = z
  .object({
    ...datasetScope,
    field: z
      .string()
      .min(1)
      .max(128)
      .describe("A field from list_chart_fields with valueLookup: true, e.g. FeedbackRecords.sourceName."),
    search: z
      .string()
      .trim()
      .min(1)
      .max(V3_NAME_MAX_LENGTH)
      .optional()
      .describe("Only values containing this text. Use it when a field has more than 100 values."),
  })
  .strict();
export type TMcpListChartFieldValuesInput = z.infer<typeof ZMcpListChartFieldValuesInput>;

export const ZMcpChartFieldValuesOutput = mcpToolOutput(z.array(ZV3ChartFieldValue));

export const ZMcpListDashboardsInput = z
  .object({
    workspaceId: ZId.describe("Workspace whose dashboards to list, from list_workspaces."),
    ...listPaging,
    chartId: ZId.optional().describe("Only the dashboards that hold this chart."),
  })
  .strict();
export type TMcpListDashboardsInput = z.infer<typeof ZMcpListDashboardsInput>;

export const ZMcpDashboardIdInput = z.object({ dashboardId: ZId.describe("The dashboard's id.") }).strict();
export type TMcpDashboardIdInput = z.infer<typeof ZMcpDashboardIdInput>;

export const ZMcpDashboardListOutput = mcpToolOutput(z.array(ZV3DashboardListItem), ZMcpCursorListMeta);
export const ZMcpDashboardOutput = mcpToolOutput(ZV3DashboardResource);

export const ZMcpCreateDashboardInput = z
  .object({
    workspaceId: ZId.describe("Workspace to create the dashboard in, from list_workspaces."),
    name: ZV3DashboardName.describe("Dashboard name, unique within the workspace."),
  })
  .strict();
export type TMcpCreateDashboardInput = z.infer<typeof ZMcpCreateDashboardInput>;

export const ZMcpUpdateDashboardInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to rename."),
    name: ZV3DashboardName.describe("New name, unique within the workspace."),
  })
  .strict();
export type TMcpUpdateDashboardInput = z.infer<typeof ZMcpUpdateDashboardInput>;

export const ZMcpDuplicateDashboardInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to copy."),
    name: ZV3DashboardName.optional().describe(
      'Name for the copy, unique within the workspace. Without one it is named "<original> (copy)".'
    ),
  })
  .strict();
export type TMcpDuplicateDashboardInput = z.infer<typeof ZMcpDuplicateDashboardInput>;

const ZMcpWidgetLayout = ZV3WidgetLayoutInput.describe(
  "Position and size on the 12-column grid in whole units: x 0-11, w 1-12 with x + w <= 12, y 0-1000, h 1-8. Widgets may leave gaps but not overlap; get_dashboard shows where the others are."
);

const ZMcpPageId = ZId.describe(
  "A page of the dashboard, from get_dashboard's pages. Leave it out for the first page."
);

export const ZMcpAddChartToDashboardInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to add the chart to."),
    chartId: ZId.describe(
      "A chart in the same workspace. A chart appears at most once per page, but can sit on several pages."
    ),
    pageId: ZMcpPageId.optional(),
    layout: ZMcpWidgetLayout.optional().describe(
      "Where to put it. Leave it out to place the chart in the first open slot at its type's default size."
    ),
  })
  .strict();
export type TMcpAddChartToDashboardInput = z.infer<typeof ZMcpAddChartToDashboardInput>;

/**
 * An image block's settings as an agent sets them. The file itself is uploaded in the app; an agent can
 * add an empty image block or change how an uploaded image shows, never point it at a file.
 */
const ZMcpImageBlockSettings = ZDashboardImageContent.omit({ fileUrl: true })
  .partial()
  .strict()
  .describe("fit (fit | fill), position (left | center | right) and alt text.");

/** A text block's content: plain text, a headline, a description, or both. */
const ZMcpTextBlockContent = z
  .object({
    headline: z.string().max(MAX_TEXT_BLOCK_HEADLINE_LENGTH).describe("Shown as a heading. Plain text."),
    description: z
      .string()
      .max(MAX_TEXT_BLOCK_DESCRIPTION_LENGTH)
      .describe("Shown below, line breaks kept. Plain text, no links."),
  })
  .strict();

export const ZMcpAddDashboardBlockInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to add the block to."),
    pageId: ZMcpPageId.optional(),
    kind: z
      .enum(LAYOUT_BLOCK_KINDS)
      .describe(
        "text: a headline and description; separator: a horizontal line; image: an empty image block."
      ),
    text: ZMcpTextBlockContent.optional().describe(
      "For kind text: its content; headline or description non-empty."
    ),
    image: ZMcpImageBlockSettings.optional().describe("For kind image: how the image shows once uploaded."),
    layout: ZMcpWidgetLayout.optional().describe(
      "Where to put it. Leave it out for the first open slot: text 9 columns wide, image 3, separator the full row."
    ),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.kind === "text" && !input.text) {
      ctx.addIssue({ code: "custom", message: "A text block needs text.", path: ["text"] });
    }
    if (input.kind !== "text" && input.text) {
      ctx.addIssue({ code: "custom", message: "Only a text block takes text.", path: ["text"] });
    }
    if (input.kind !== "image" && input.image) {
      ctx.addIssue({ code: "custom", message: "Only an image block takes image.", path: ["image"] });
    }
  });
export type TMcpAddDashboardBlockInput = z.infer<typeof ZMcpAddDashboardBlockInput>;

export const ZMcpUpdateWidgetInput = z
  .object({
    dashboardId: ZId.describe("The dashboard the widget is on."),
    widgetId: ZId.describe("The widget to change, from get_dashboard."),
    layout: ZMcpWidgetLayout.optional(),
    chartId: ZId.optional().describe(
      "Chart widgets only: show another chart in this widget's place, e.g. a copy made with duplicate_chart. It must not already be on the widget's page."
    ),
    pageId: ZId.optional().describe(
      "Move the widget to another page of the dashboard; without a layout it takes the first open slot there."
    ),
    text: ZMcpTextBlockContent.partial()
      .strict()
      .optional()
      .describe("Text blocks only: the parts of the text to replace."),
    image: ZMcpImageBlockSettings.optional().describe("Image blocks only: the settings to change."),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.text && input.image) {
      ctx.addIssue({ code: "custom", message: "Send text or image, not both.", path: ["image"] });
    }
    refuseEmptyWidgetUpdate({ ...input, content: input.text ?? input.image }, ctx);
  });
export type TMcpUpdateWidgetInput = z.infer<typeof ZMcpUpdateWidgetInput>;

export const ZMcpCreateDashboardPageInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to add the page to."),
    name: ZV3DashboardPageName.describe("The page's tab name."),
  })
  .strict();
export type TMcpCreateDashboardPageInput = z.infer<typeof ZMcpCreateDashboardPageInput>;

export const ZMcpUpdateDashboardPageInput = z
  .object({
    dashboardId: ZId.describe("The dashboard the page is on."),
    pageId: ZId.describe("The page to rename, from get_dashboard."),
    name: ZV3DashboardPageName.describe("The new tab name."),
  })
  .strict();
export type TMcpUpdateDashboardPageInput = z.infer<typeof ZMcpUpdateDashboardPageInput>;

export const ZMcpDeleteDashboardPageInput = z
  .object({
    dashboardId: ZId.describe("The dashboard the page is on."),
    pageId: ZId.describe("The page to delete, from get_dashboard. Not the dashboard's only page."),
  })
  .strict();
export type TMcpDeleteDashboardPageInput = z.infer<typeof ZMcpDeleteDashboardPageInput>;

export const ZMcpDashboardPageOutput = mcpToolOutput(ZV3DashboardPage);

export const ZMcpRemoveChartFromDashboardInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to take the chart off."),
    widgetId: ZId.describe("The widget showing the chart, from get_dashboard."),
  })
  .strict();
export type TMcpRemoveChartFromDashboardInput = z.infer<typeof ZMcpRemoveChartFromDashboardInput>;

export const ZMcpWidgetOutput = mcpToolOutput(ZV3DashboardWidget);

export const ZMcpUpdateDashboardLayoutInput = z
  .object({
    dashboardId: ZId.describe("The dashboard to rearrange."),
    expectedUpdatedAt: z.iso
      .datetime({ offset: true })
      .describe(
        "The dashboard's updatedAt from your get_dashboard read. If it changed since, nothing is saved: read it again and retry."
      ),
    widgets: z
      .array(
        z
          .object({
            widgetId: ZId.describe("A widget from get_dashboard."),
            layout: ZMcpWidgetLayout,
          })
          .strict()
      )
      .max(MAX_WIDGETS_PER_WRITE)
      .describe("Every widget on the dashboard, each exactly once, with its new layout."),
  })
  .strict()
  .superRefine((input, ctx) => refuseRepeatedWidgets(input.widgets, ctx));
export type TMcpUpdateDashboardLayoutInput = z.infer<typeof ZMcpUpdateDashboardLayoutInput>;

/** A locked filter as an agent sends it: as `get_dashboard` reads it, its id optional for a new one. */
const ZMcpLockedDashboardFilter = z
  .object({
    id: ZLockedDashboardFilter.shape.id
      .optional()
      .describe(
        "The filter's id from get_dashboard, to keep an existing filter. Leave it out for a new one."
      ),
    field: ZLockedDashboardFilter.shape.field.describe(
      "A dimension from list_chart_fields, or an embedded-data field (FeedbackRecords.ed_…) of a dataset the dashboard's charts read, as list_dashboard_filter_fields lists them."
    ),
    operator: ZLockedDashboardFilter.shape.operator.describe(
      "How the field is compared with the values; the field must allow it. gt, gte, lt and lte on an embedded-data field need it to be type number in list_dashboard_filter_fields."
    ),
    label: ZLockedDashboardFilter.shape.label.describe(
      "What readers see the filter as, e.g. the field's label."
    ),
    values: ZLockedDashboardFilter.shape.values.describe(FILTER_VALUES_DESCRIPTION),
  })
  .strict()
  .superRefine(refuseValuesNotSuitingOperator);

/** One Open filter as a write sends it: a locked one's fields, its values the defaults and allowed empty. */
const ZMcpOpenDashboardFilter = z
  .object({
    ...ZMcpLockedDashboardFilter.shape,
    operator: ZOpenDashboardFilter.shape.operator.describe(
      "How the field is compared with the values; readers cannot change it. set and notSet take no value to pick, so they can only be locked."
    ),
    values: ZOpenDashboardFilter.shape.values.describe(
      "The defaults everyone starts from. Empty: the filter narrows nothing until a person picks."
    ),
  })
  .strict()
  .refine(({ operator }) => dashboardFilterTakesValues(operator), {
    message: "set and notSet can only be locked: send the filter in filters.",
    path: ["operator"],
  });

/** A placeholder id for a new filter, outside cuid2's alphabet so it never matches a sent one. */
export const newDashboardFilterPlaceholderId = (index: number): string => `new:${index}`;

const refuseInvalidSentFilters = (
  filters: (Omit<TDashboardFilter, "id"> & { id?: string; values: string[] })[],
  ctx: z.RefinementCtx
): void =>
  refuseInvalidDashboardFilters(
    filters.map((filter, index) => ({ ...filter, id: filter.id ?? newDashboardFilterPlaceholderId(index) })),
    ctx
  );

export const ZMcpSetDashboardFiltersInput = z
  .object({
    dashboardId: ZId.describe("The dashboard whose filters to set."),
    expectedUpdatedAt: z.iso
      .datetime({ offset: true })
      .describe(
        "The dashboard's updatedAt from your get_dashboard read. If it changed since, nothing is saved: read it again and retry."
      ),
    filters: z
      .array(ZMcpLockedDashboardFilter)
      .max(MAX_DASHBOARD_FILTERS)
      .superRefine(refuseInvalidSentFilters)
      .optional()
      .describe(
        `Every locked filter the dashboard should have, at most ${MAX_DASHBOARD_FILTERS}, replacing the saved ones: keep one by sending it back as get_dashboard read it, change one by sending it changed, remove one by leaving it out. An empty list removes them all. Every filter applies to every reader, ANDed together. Left out, the locked filters stay as they are.`
      ),
    openFilters: z
      .array(ZMcpOpenDashboardFilter)
      .max(MAX_DASHBOARD_FILTERS)
      .superRefine(refuseInvalidSentFilters)
      .optional()
      .describe(
        `Every Open filter the dashboard should have, at most ${MAX_DASHBOARD_FILTERS}, replacing the saved ones as filters does. An Open filter is offered to every reader with its values as defaults; each person changes the values for themselves. Reads here never apply it. Left out, the Open filters stay as they are.`
      ),
  })
  .strict()
  .superRefine(refuseEmptyFiltersWrite);
export type TMcpSetDashboardFiltersInput = z.infer<typeof ZMcpSetDashboardFiltersInput>;

export const ZMcpDuplicateChartInput = z
  .object({
    chartId: ZId.describe("The chart to copy."),
    name: ZV3ChartName.optional().describe(
      'Name for the copy, unique within the workspace. Without one it is named "<original> (copy)".'
    ),
    dashboardId: ZId.optional().describe(
      "Also put the copy on this dashboard, in the same step: if that fails, no copy is left behind."
    ),
    pageId: ZId.optional().describe(
      "The page of dashboardId to put the copy on; its first page without one."
    ),
    layout: ZMcpWidgetLayout.optional().describe(
      "Where to put the copy on dashboardId. Leave it out for the first open slot."
    ),
  })
  .strict()
  .superRefine(refuseLayoutWithoutDashboard);
export type TMcpDuplicateChartInput = z.infer<typeof ZMcpDuplicateChartInput>;
