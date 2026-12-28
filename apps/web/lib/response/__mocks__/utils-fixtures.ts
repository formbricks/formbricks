import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";

/**
 * A survey as a reader actually receives it: `transformPrismaSurvey` inlines the EmbeddedData rows
 * next to the legacy columns, and since ENG-2412 those rows are the only thing the accessors read.
 * Fixtures that declare `variables` / `hiddenFields` alone describe a row nobody reads.
 */
// Returns a full TSurvey because that is what every consumer takes. Deliberately not
// generic: inferring the type parameter from those uses made TypeScript demand the whole survey
// shape from fixtures that are partial on purpose.
export const asRead = (survey: Partial<TSurvey>): TSurvey =>
  ({ ...survey, embeddedFields: embeddedFieldsFromLegacyInput(survey) }) as unknown as TSurvey;

/** One stored ingested row whose display name need not match the key its value lives under. */
export const ingestedRow = (name: string, storageKey: string): TLinkedEmbeddedField => ({
  field: { name, key: null, source: "ingested", dataType: "string", defaultValue: null, locked: false },
  link: { storageKey },
});
export const textSurvey: Partial<TSurvey> = {
  id: "s2",
  name: "TextSurvey",
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        {
          id: "qText",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Text Q" },
          required: false,
          isDraft: false,
          charLimit: {},
          inputType: "text",
        },
        {
          id: "qNum",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Num Q" },
          required: false,
          isDraft: false,
          charLimit: {},
          inputType: "number",
        },
      ],
    },
  ],
  questions: [],
  type: "app",
  hiddenFields: { enabled: false, fieldIds: [] },
  createdAt: new Date(),
  updatedAt: new Date(),
  workspaceId: "e2",
  createdBy: "u2",
  status: "inProgress",
};

export const reservedSurvey = asRead({
  id: "s3",
  name: "ReservedSurvey",
  blocks: [],
  questions: [],
  type: "link",
  hiddenFields: { enabled: true, fieldIds: [] },
  variables: [{ id: "var_score", name: "score", type: "number" as const, value: 0 }],
  createdAt: new Date(),
  updatedAt: new Date(),
  workspaceId: "e3",
  createdBy: "u3",
  status: "inProgress",
});
