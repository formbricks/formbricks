import { z } from "zod";
import { ZChartConfig } from "@formbricks/types/analysis";

/**
 * The public shapes the chart operations answer with, as Zod. The MCP tools advertise them as their
 * `outputSchema`, and the operation tests parse responses through them, so the shape a client is told
 * about and the shape the serializer emits are the same object.
 */

export const ZV3ChartField = z
  .object({
    name: z.string(),
    kind: z.enum(["measure", "dimension", "timeDimension"]),
    type: z.enum(["number", "string", "time", "boolean"]),
    label: z.string(),
    description: z.string().nullable(),
    filterOperators: z.array(z.string()),
    granularities: z.array(z.string()),
    valueLookup: z.boolean(),
    key: z.string().optional(),
  })
  .strict();

/**
 * A question of the dataset an answer rule (`FeedbackRecords.answer`) may name (C14): its kind decides the
 * operators it takes, and each option's `value` is the rule value to send, `"<questionId>:<valueKey>"`.
 */
export const ZV3ChartAnswerQuestion = z
  .object({
    id: z.string(),
    label: z.string(),
    kind: z.enum(["choice", "multi", "number"]),
    operators: z.array(z.enum(["equals", "notEquals"])),
    options: z.array(z.object({ value: z.string(), label: z.string() }).strict()),
  })
  .strict();

/** A question a `FeedbackRecords.fieldId` filter may name (ENG-7323): the id to filter by, the label to show. */
export const ZV3ChartQuestion = z.object({ id: z.string(), label: z.string() }).strict();

export const ZV3ChartFieldCatalog = z
  .object({
    fields: z.array(ZV3ChartField),
    datePresets: z.array(z.string()),
    answerQuestions: z.array(ZV3ChartAnswerQuestion),
    questions: z.array(ZV3ChartQuestion),
    /** Whether `fields` lists the dataset's topic fields, and why not (ENG-6989). */
    topicsStatus: z.enum(["active", "inactive", "unavailable", "forbidden"]),
  })
  .strict();

export type TV3ChartFieldCatalog = z.infer<typeof ZV3ChartFieldCatalog>;

/** A dashboard holding a chart, as a chart embeds it. */
export const ZV3ChartDashboardRef = z.object({ id: z.string(), name: z.string() }).strict();

export const ZV3ChartResource = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    datasetId: z.string(),
    name: z.string(),
    type: z.enum(["area", "bar", "pie", "big_number", "matrix"]),
    query: z.record(z.string(), z.unknown()),
    config: z.record(z.string(), z.unknown()),
    creator: z.object({ name: z.string() }).strict().nullable(),
    dashboards: z.array(ZV3ChartDashboardRef),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type TV3ChartResource = z.infer<typeof ZV3ChartResource>;

/** Both ends included: calendar days, or instants for a range with a time of day ("last 24 hours"). */
const ZV3Period = z.object({ from: z.string(), to: z.string() }).strict();

/**
 * A Big number's earlier value (ENG-8562): what its first measure was over `earlierPeriod`, read under the
 * same filters and the same access as the rows. `earlierValue` is null when nothing was collected then.
 */
export const ZV3ChartComparison = z
  .object({
    compareWith: ZChartConfig.shape.compareWith.unwrap(),
    earlierValue: z.number().nullable(),
    earlierPeriod: ZV3Period,
    currentPeriod: ZV3Period,
    /** The zone both periods are cut in, and instants are read in. */
    timeZone: z.string(),
  })
  .strict();
export type TV3ChartComparison = z.infer<typeof ZV3ChartComparison>;

/** What a chart query returns: the rows a renderer draws, the label maps it reads them with, and the
 * query as it ran (after option grouping and the requested date range). */
export const ZV3ChartData = z
  .object({
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    optionLabels: z.record(z.string(), z.string()),
    fieldLabels: z.record(z.string(), z.string()),
    memberLabels: z.record(z.string(), z.string()),
    query: z.record(z.string(), z.unknown()),
    /** Absent when the chart compares with nothing, or has no date range to move ("All time"). */
    comparison: ZV3ChartComparison.optional(),
  })
  .strict();

export type TV3ChartData = z.infer<typeof ZV3ChartData>;

/** One stored value of a field, with the field type when the field is the question label. */
export const ZV3ChartFieldValue = z.object({ value: z.string(), fieldType: z.string().optional() }).strict();
