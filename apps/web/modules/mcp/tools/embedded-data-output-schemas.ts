import { z } from "zod";
import { ZEmbeddedDataDefaultValue, ZEmbeddedDataType } from "@formbricks/types/embedded-data";
import type {
  TEmbeddedDataBulkCreateResource,
  TEmbeddedDataResource,
  TEmbeddedDataWithUsageResource,
} from "@/app/api/internal/embedded-data/serializers";
import { mcpToolOutput } from "./output-schemas";

/**
 * Output schemas for the Embedded Data library tools, apart from the inputs so the strict-input test covers
 * only inputs. The library is not in the public OpenAPI document, so there is no generated Zod schema; these
 * are typed against the serializers instead: a field a serializer adds or drops fails the typecheck here.
 */

/** Open, as the other tools' outputs are: a client holding an older tool list still accepts a new field. */
const openObject = <TShape extends z.ZodRawShape>(shape: TShape) =>
  // oxlint-disable-next-line formbricks/no-loose-schema -- describes what a tool returns; never parses input
  z.object(shape).loose();

const fieldShape = {
  id: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  source: z.enum(["computed", "ingested", "reserved"]),
  dataType: ZEmbeddedDataType,
  defaultValue: ZEmbeddedDataDefaultValue,
  locked: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
};

const ZMcpEmbeddedDataField = openObject(fieldShape) satisfies z.ZodType<TEmbeddedDataResource>;

const ZMcpEmbeddedDataFieldWithUsage = openObject({
  ...fieldShape,
  surveyCount: z.number().int(),
  surveys: z.array(openObject({ id: z.string(), name: z.string(), status: z.string() })),
  hiddenSurveyCount: z.number().int(),
}) satisfies z.ZodType<
  Omit<TEmbeddedDataWithUsageResource, "surveys"> & {
    surveys: { id: string; name: string; status: string }[];
  }
>;

const ZMcpEmbeddedDataBulkCreateResult = openObject({
  summary: z.object({
    created: z.number().int(),
    unchanged: z.number().int(),
    conflict: z.number().int(),
  }),
  rows: z.array(
    openObject({
      index: z.number().int(),
      key: z.string(),
      id: z.string(),
      status: z.enum(["created", "unchanged", "conflict"]),
      stored: ZMcpEmbeddedDataField.optional(),
    })
  ),
}) satisfies z.ZodType<TEmbeddedDataBulkCreateResource>;

export const ZMcpEmbeddedDataFieldListOutput = mcpToolOutput(z.array(ZMcpEmbeddedDataFieldWithUsage));
export const ZMcpEmbeddedDataFieldOutput = mcpToolOutput(ZMcpEmbeddedDataField);
export const ZMcpEmbeddedDataBulkCreateOutput = mcpToolOutput(ZMcpEmbeddedDataBulkCreateResult);
