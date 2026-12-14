import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";

/** A response and its survey, shared by the survey response email's tests. */
export const response = {
  id: "cm9zr4rsp000708l8bqccpfrx",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  data: { email: "jane@example.com", name: "Jane", utm: "newsletter" },
  variables: { var1: "pro" },
  language: "en-US",
} as unknown as TResponse;

export const survey = {
  id: "cm9zr4mps000008l8btfy1vtz",
  blocks: [],
  languages: [],
  variables: [{ id: "var1", name: "plan", type: "text" }],
  hiddenFields: { enabled: true, fieldIds: ["utm"] },
  // The rows are what the accessors read since ENG-2412; a real survey read carries both.
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables: [{ id: "var1", name: "plan", type: "text", value: "" }],
    hiddenFields: { enabled: true, fieldIds: ["utm"] },
  }),
} as unknown as TSurvey;
