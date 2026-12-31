import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { NULL_BYTE_MESSAGE, hasNoNullByte } from "@formbricks/types/embedded-data";
import {
  ZEmbeddedDataBulkCreateBody,
  ZEmbeddedDataCreateBody,
  ZEmbeddedDataPromoteBody,
  ZEmbeddedDataUpdateBody,
} from "@/app/api/internal/embedded-data/schemas";
import {
  EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS,
  EMBEDDED_DATA_LIBRARY_MAX_FIELDS,
} from "@/modules/embedded-data/limits";

/**
 * Input schemas for the Embedded Data library tools (outputs: `embedded-data-output-schemas.ts`). The fields
 * are the internal routes' own body fields, so their caps can't drift apart. Every object is strict, and a
 * tool that names a field or a survey takes no workspace: the operation resolves it from the row.
 */

const create = ZEmbeddedDataCreateBody.shape;
const update = ZEmbeddedDataUpdateBody.shape;
const promote = ZEmbeddedDataPromoteBody.shape;

const KEY_RULES =
  "lowercase letters, digits and underscores, starting with a letter, unique in the workspace. Can't be changed later.";

export const ZMcpListEmbeddedDataFieldsInput = z.strictObject({
  workspaceId: ZId.describe("Workspace whose Embedded Data library to list."),
});
export type TMcpListEmbeddedDataFieldsInput = z.infer<typeof ZMcpListEmbeddedDataFieldsInput>;

const ZMcpNewEmbeddedDataField = z.strictObject({
  key: create.key.describe(
    `The name surveys link the field by, and the URL parameter that fills an ingested one: ${KEY_RULES}`
  ),
  name: create.name.describe("Display name."),
  description: create.description.describe("What the field holds."),
  // `reserved` is the built-in catalog's source; no row can have it.
  source: create.source
    .exclude(["reserved"])
    .describe(
      "ingested: arrives with the response, by URL parameter or SDK. computed: set by survey logic. Can't be changed later."
    ),
  dataType: create.dataType.describe("Type of the values: string (default), number, boolean or date."),
  defaultValue: create.defaultValue.describe(
    "Value when nothing else sets one; its type matches dataType (a date is an ISO 8601 string)."
  ),
  locked: create.locked.describe(
    "Ingested fields only: true ignores values from outside, so the field always holds its default."
  ),
});

export const ZMcpCreateEmbeddedDataFieldsInput = ZEmbeddedDataBulkCreateBody.extend({
  workspaceId: ZId.describe("Workspace to add the fields to."),
  fields: z
    .array(ZMcpNewEmbeddedDataField)
    .min(1)
    .describe(
      `The fields to add, at most ${EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS} per call and ${EMBEDDED_DATA_LIBRARY_MAX_FIELDS} per workspace.`
    ),
}).strict();
export type TMcpCreateEmbeddedDataFieldsInput = z.infer<typeof ZMcpCreateEmbeddedDataFieldsInput>;

export const ZMcpUpdateEmbeddedDataFieldInput = z
  .strictObject({
    embeddedDataId: ZId.describe("Library field to change: id from list_embedded_data_fields."),
    name: update.name.describe("New display name; left out, it stays as it is."),
    description: update.description.describe("New description; null clears it, left out it stays as it is."),
    defaultValue: update.defaultValue.describe(
      "New default value, of the field's data type; null clears it, left out it stays as it is."
    ),
    locked: update.locked.describe("Ingested fields only: whether values from outside are ignored."),
  })
  .refine(
    ({ embeddedDataId: _id, ...changes }) => Object.values(changes).some((change) => change !== undefined),
    "Send at least one of name, description, defaultValue or locked"
  );
export type TMcpUpdateEmbeddedDataFieldInput = z.infer<typeof ZMcpUpdateEmbeddedDataFieldInput>;

/** Far above any real key: stored ones have no cap of their own. */
const STORAGE_KEY_MAX_LENGTH = 1000;

export const ZMcpPromoteSurveyEmbeddedFieldInput = z.strictObject({
  surveyId: ZId.describe("Survey the field belongs to."),
  storageKey: z
    .string()
    .min(1)
    .max(STORAGE_KEY_MAX_LENGTH)
    .refine(hasNoNullByte, `Storage key ${NULL_BYTE_MESSAGE}`)
    .describe("The field's storageKey in the survey's embeddedFields, from get_survey."),
  key: promote.key.describe(`Library key to file the field under: ${KEY_RULES}`),
  description: promote.description.describe("New description; null clears it, left out it stays as it is."),
});
export type TMcpPromoteSurveyEmbeddedFieldInput = z.infer<typeof ZMcpPromoteSurveyEmbeddedFieldInput>;
