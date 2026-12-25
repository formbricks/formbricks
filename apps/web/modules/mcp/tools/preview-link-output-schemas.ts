import { zSurveyPreviewLink } from "@formbricks/api-v3-schemas";
import { mcpToolOutput } from "./output-schemas";

/** What every preview link tool answers with, built from the generated v3 schema and never retyped. */
export const ZMcpSurveyPreviewLinkOutput = mcpToolOutput(zSurveyPreviewLink);
