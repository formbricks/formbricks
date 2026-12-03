import { z } from "zod";
import {
  zContactDirectoryListMeta,
  zContactDirectoryResource,
  zContactDirectoryTargetedSurveys,
} from "@formbricks/api-v3-schemas";
import { mcpToolOutput } from "./output-schemas";

/**
 * What the contact directory tools answer with, built from the generated v3 resource schemas and never
 * retyped, so the tool output and the REST contract can't drift apart. Apart from
 * `contact-directory-schemas.ts`, which `schemas.test.ts` holds to "no open object", because the shared
 * error envelope's `invalid_params` items are deliberately loose.
 */

export const ZMcpContactDirectoryOutput = mcpToolOutput(zContactDirectoryResource);

// A contact directory list's `meta` is the limit and cursor only, so the shared envelope's `meta`, which
// carries a total, is replaced rather than satisfied.
export const ZMcpContactDirectoryListOutput = mcpToolOutput(z.array(zContactDirectoryResource)).extend({
  meta: zContactDirectoryListMeta.optional(),
});

export const ZMcpContactDirectoryTargetedSurveysOutput = mcpToolOutput(zContactDirectoryTargetedSurveys);

// The unlink answers 204: an acknowledgement, with no `data`.
export { ZMcpAcknowledgement as ZMcpUnlinkWorkspaceOutput } from "./output-schemas";
