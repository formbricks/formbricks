import { z } from "zod";
import {
  MAX_TEXT_BLOCK_DESCRIPTION_LENGTH,
  MAX_TEXT_BLOCK_HEADLINE_LENGTH,
  ZDashboardImageContent,
  ZDashboardWidgetKind,
} from "@formbricks/types/analysis";
import { ZV3ChartData, ZV3ChartResource } from "@/app/api/v3/charts/lib/resources";
import { DASHBOARD_FILTER_OPERATORS } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";

/** A widget's place on the dashboard's 12-column grid. */
export const ZV3WidgetLayout = z
  .object({
    x: z.number().int(),
    y: z.number().int(),
    w: z.number().int(),
    h: z.number().int(),
  })
  .strict();

export type TV3WidgetLayout = z.infer<typeof ZV3WidgetLayout>;

const dashboardBase = {
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  creator: z.object({ name: z.string() }).strict().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/** A dashboard in a list: its widgets counted rather than loaded, so a list stays cheap. */
export const ZV3DashboardListItem = z.object({ ...dashboardBase, widgetCount: z.number().int() }).strict();
export type TV3DashboardListItem = z.infer<typeof ZV3DashboardListItem>;

/**
 * A text block's content as read: the write refuses both parts empty, the read describes what is stored.
 */
const ZV3TextBlockContent = z
  .object({
    headline: z.string().max(MAX_TEXT_BLOCK_HEADLINE_LENGTH),
    description: z.string().max(MAX_TEXT_BLOCK_DESCRIPTION_LENGTH),
  })
  .strict();

/**
 * One block on one Dashboard page: a chart's placement (`kind: chart`, with `chartId` and `chart`, exactly
 * what reading the chart returns) or a layout block — an image or text block with its `content`, or a
 * separator. `chartId` and `chart` are null on a layout block; `content` is null on a chart and a separator.
 */
export const ZV3DashboardWidget = z
  .object({
    id: z.string(),
    pageId: z.string(),
    kind: ZDashboardWidgetKind,
    chartId: z.string().nullable(),
    layout: ZV3WidgetLayout,
    order: z.number().int(),
    chart: ZV3ChartResource.nullable(),
    content: z.union([ZDashboardImageContent, ZV3TextBlockContent]).nullable(),
  })
  .strict();
export type TV3DashboardWidget = z.infer<typeof ZV3DashboardWidget>;

/**
 * A Dashboard page: a tab of the dashboard, in `order`. While `limited` is false every team that can open
 * the dashboard sees it ("All teams"); while it is true only the Dashboard Viewers of `teamIds` do, and none
 * when `teamIds` is empty (a page limited to no team, or whose limited teams were all deleted).
 */
export const ZV3DashboardPage = z
  .object({
    id: z.string(),
    name: z.string(),
    order: z.number().int(),
    limited: z.boolean(),
    teamIds: z.array(z.string()),
  })
  .strict();
export type TV3DashboardPage = z.infer<typeof ZV3DashboardPage>;

/**
 * One locked dashboard filter as read: the field, the operator and the values an editor locked it to, and
 * its label. Every read of the dashboard's charts applies it, whoever reads them.
 */
export const ZV3DashboardFilter = z
  .object({
    id: z.string(),
    field: z.string(),
    operator: z.enum(DASHBOARD_FILTER_OPERATORS),
    label: z.string(),
    values: z.array(z.string()),
  })
  .strict();
export type TV3DashboardFilter = z.infer<typeof ZV3DashboardFilter>;

/**
 * What the reader's Dashboard Viewer access (ADR-0061) leaves them, on a dashboard read: one chip per
 * condition of the datasets on the pages they can open, and whether they see every record
 * (`unrestricted`), only matching ones (`restricted`), or nothing because an attribute a condition needs
 * has no value (`unmatched`). Owners, Managers, Members and API keys always read `unrestricted`.
 */
export const ZV3DashboardViewerAccess = z
  .object({
    status: z.enum(["unrestricted", "restricted", "unmatched"]),
    chips: z.array(
      z.object({ label: z.string(), values: z.array(z.string()), attributeLabel: z.string() }).strict()
    ),
  })
  .strict();
export type TV3DashboardViewerAccess = z.infer<typeof ZV3DashboardViewerAccess>;

export const ZV3DashboardResource = z
  .object({
    ...dashboardBase,
    filters: z.array(ZV3DashboardFilter),
    /** Pinned for everyone, each person changing the values for themselves; reads do not apply them. */
    openFilters: z.array(ZV3DashboardFilter),
    pages: z.array(ZV3DashboardPage),
    widgets: z.array(ZV3DashboardWidget),
    /** Only on `GET /api/v3/dashboards/{dashboardId}`: the reader's Dashboard Viewer access. */
    viewerAccess: ZV3DashboardViewerAccess.optional(),
  })
  .strict();
export type TV3DashboardResource = z.infer<typeof ZV3DashboardResource>;

/**
 * A chart's data read through its dashboard: the chart data body, plus the picked filters the chart cannot
 * be narrowed by — its Feedback Dataset has no field for them, or they need a Sentiment or Emotions value
 * the chart's answers (all non-text) never carry. When there are any, `rows` is empty: the chart cannot be
 * narrowed to the pick, so it shows nothing rather than more than was picked.
 */
export const ZV3DashboardChartData = ZV3ChartData.extend({
  unfilterableFilters: z.array(z.object({ id: z.string(), label: z.string() }).strict()),
}).strict();
export type TV3DashboardChartData = z.infer<typeof ZV3DashboardChartData>;

/**
 * One page of a dashboard filter's value list: up to 100 values in order, and whether more match. A value
 * stored as an id a survey names (an answer's option, a source, an ending) carries the `label` it is shown by.
 */
export const ZV3DashboardFilterValues = z
  .object({
    values: z.array(z.object({ value: z.string(), label: z.string().optional() }).strict()),
    hasMore: z.boolean(),
  })
  .strict();
export type TV3DashboardFilterValues = z.infer<typeof ZV3DashboardFilterValues>;

/**
 * The embedded-data fields a dashboard's filters can use: each key of the Feedback Datasets its charts read,
 * once, in key order, with the member a filter names (`FeedbackRecords.ed_*`), the label it is shown by, and
 * its `type` on this dashboard: `number` when every Embedded Data field it holds is a number field
 * (`getNumericEmbeddedFields`), which a filter may then compare with `gt` / `gte` / `lt` / `lte`; `string`
 * otherwise. And `topicFields`: the topic fields, when a chart's dataset has an active taxonomy (ENG-6990).
 */
export const ZV3DashboardFilterFields = z
  .object({
    fields: z.array(
      z
        .object({ name: z.string(), key: z.string(), label: z.string(), type: z.enum(["string", "number"]) })
        .strict()
    ),
    topicFields: z.array(z.object({ name: z.string(), label: z.string() }).strict()),
  })
  .strict();
export type TV3DashboardFilterFields = z.infer<typeof ZV3DashboardFilterFields>;
