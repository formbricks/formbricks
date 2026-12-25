import { metadataSurvey, mockSurveyId } from "./__mocks__/metadata-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { getBasicSurveyMetadata } from "./lib/metadata-utils";
import { getGenericSurveyMetadata, getMetadataForSurveyPreview } from "./metadata";

const language = (code: string, isDefault: boolean, enabled: boolean) => ({
  default: isDefault,
  enabled,
  language: { id: code, code, alias: null, workspaceId: "w", createdAt: new Date(), updatedAt: new Date() },
});

/** The language the title and description are read in, and the languages it is matched against. */
const metadataLanguage = () => {
  const [, languageCode, survey, acceptedLanguages] = vi.mocked(getBasicSurveyMetadata).mock.lastCall!;
  return {
    languageCode,
    enabled: survey?.languages.map(({ enabled }) => enabled),
    acceptedLanguages,
  };
};

// German is off for respondents (ADR 0119): a preview opens in it when asked, and never by itself.
describe("getMetadataForSurveyPreview", () => {
  beforeEach(() => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(
      metadataSurvey({
        autoSelectLanguage: true,
        languages: [language("en-US", true, true), language("de-DE", false, false)],
      })
    );
  });

  test("uses a language that is off for respondents when the address asks for it", async () => {
    await getMetadataForSurveyPreview(mockSurveyId, "de", []);
    expect(metadataLanguage()).toEqual({
      languageCode: "de-DE",
      enabled: [true, true],
      acceptedLanguages: [],
    });
  });

  test("doesn't pick that language from the browser", async () => {
    await getMetadataForSurveyPreview(mockSurveyId, undefined, ["de-DE"]);
    expect(metadataLanguage()).toMatchObject({ languageCode: "default", acceptedLanguages: [] });
  });

  test("gives a dead link the generic metadata", async () => {
    expect(await getMetadataForSurveyPreview(null, "de", [])).toEqual(getGenericSurveyMetadata());
  });
});
