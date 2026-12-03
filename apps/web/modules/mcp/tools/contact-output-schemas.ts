import {
  zBulkUpsertContactsResult,
  zContactAttributeKeyResource,
  zContactResource,
} from "@formbricks/api-v3-schemas";
import { mcpToolOutput } from "./output-schemas";

/**
 * What the contact tools answer with, built from the generated v3 resource schema and never retyped, so
 * the tool output and the REST contract can't drift apart. Kept apart from `contact-schemas.ts`, which
 * `schemas.test.ts` holds to "no open object", because the shared error envelope is deliberately loose.
 */
export const ZMcpContactOutput = mcpToolOutput(zContactResource);

/** `bulk_upsert_contacts`: the totals and each row's outcome, from the generated v3 result schema. */
export const ZMcpBulkUpsertContactsOutput = mcpToolOutput(zBulkUpsertContactsResult);

/** The contact attribute key tools: one key, from the generated v3 resource schema. */
export const ZMcpContactAttributeKeyOutput = mcpToolOutput(zContactAttributeKeyResource);
