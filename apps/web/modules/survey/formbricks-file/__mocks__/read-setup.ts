import { vi } from "vitest";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { FORMBRICKS_FILE_V1_SCHEMA_URL } from "../envelope";

vi.mock("server-only", () => ({}));

export const ACTION_CLASS_ID = "claction0000000000000001";

export const survey = () => ({
  name: "Onboarding NPS",
  type: "link",
  defaultLanguage: "en-US",
  languages: [
    { code: "en-US", default: true, enabled: true },
    { code: "de-DE", default: false, enabled: true },
  ],
  blocks: [
    {
      id: "clblock00000000000000001",
      name: "Block 1",
      elements: [
        {
          id: "nps",
          type: "nps",
          headline: { "en-US": "How likely?", "de-DE": "Wie wahrscheinlich?" },
          required: true,
        },
      ],
    },
  ],
});

export const references = () => ({ actionClasses: [], attributeKeys: [], embeddedFields: [] });

export const file = (overrides: Record<string, unknown> = {}) => ({
  $schema: FORMBRICKS_FILE_V1_SCHEMA_URL,
  formbricks: {
    format: 1,
    exportedAt: "2026-10-30T12:00:00.000Z",
    appVersion: "6.2.0",
    source: {
      surveyId: "clsurvey0000000000000001",
      workspaceId: "clworkspace0000000000001",
      updatedAt: "2026-10-29T11:30:00.000Z",
    },
  },
  survey: survey(),
  references: references(),
  ...overrides,
});

/** The refusal a read throws, for its problem code and params. */
export const refusalOf = (read: () => unknown): SurveyImportInputError => {
  try {
    read();
  } catch (error) {
    if (error instanceof SurveyImportInputError) return error;
    throw error;
  }
  throw new Error("Expected the read to refuse the file");
};
