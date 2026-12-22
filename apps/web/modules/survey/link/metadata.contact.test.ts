import {
  answeredWith,
  metadataSurvey,
  mockDescription,
  mockSurveyId,
  mockSurveyName,
  noIndexRules,
} from "./__mocks__/metadata-setup";
import { describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { generateSurveySingleUseLinkParams } from "@/lib/utils/single-use-surveys";
import { getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { getBasicSurveyMetadata } from "./lib/metadata-utils";
import { getGenericSurveyMetadata, getMetadataForContactSurvey } from "./metadata";

describe("getMetadataForContactSurvey", () => {
  test.each([
    ["a draft", { status: "draft" }],
    ["an archived", { status: "completed", archivedAt: new Date("2026-10-01T00:00:00Z") }],
    ["an app", { type: "app" }],
  ])("gives %s survey generic metadata, never its name", async (_label, state) => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(metadataSurvey(state));

    expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(getGenericSurveyMetadata());
    expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
  });

  test("gives a survey that can't be loaded generic metadata", async () => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", mockSurveyId));

    expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(getGenericSurveyMetadata());
  });

  test("gives a single-use survey opened without its link generic metadata (ENG-4041)", async () => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(
      metadataSurvey({ singleUse: { enabled: true, isEncrypted: false } })
    );

    expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(getGenericSurveyMetadata());
    expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
  });

  test("names a single-use survey opened with a valid link", async () => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(
      metadataSurvey({ singleUse: { enabled: true, isEncrypted: false } })
    );
    const link = generateSurveySingleUseLinkParams(mockSurveyId, false);

    expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId, ...link })).toMatchObject({
      title: mockSurveyName,
    });
  });

  test("gives a single-use survey opened with an already answered link generic metadata", async () => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(
      metadataSurvey({ singleUse: { enabled: true, isEncrypted: false } })
    );
    const link = generateSurveySingleUseLinkParams(mockSurveyId, false);
    answeredWith(true);

    expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId, ...link })).toEqual(
      getGenericSurveyMetadata()
    );
    expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
  });

  test("names a public survey with the /s robots rules, but without its canonical URL", async () => {
    const survey = metadataSurvey();
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey);

    const result = await getMetadataForContactSurvey({ surveyId: mockSurveyId, acceptedLanguages: ["de"] });

    expect(getBasicSurveyMetadata).toHaveBeenCalledWith(mockSurveyId, undefined, survey, ["de"]);
    expect(result).toEqual({
      title: mockSurveyName,
      description: mockDescription,
      openGraph: {
        title: mockSurveyName,
        description: mockDescription,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
      },
      twitter: {
        title: mockSurveyName,
        description: mockDescription,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
      },
      robots: noIndexRules,
    });
  });

  // A personal link that ends up public must not be indexed any more than an /s link (ENG-7436).
  test.each([
    ["a public survey", () => metadataSurvey()],
    [
      "a single-use survey opened without its link",
      () => metadataSurvey({ singleUse: { enabled: true, isEncrypted: false } }),
    ],
  ])("asks search engines not to index %s, like /s", async (_label, survey) => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey());

    const contact = await getMetadataForContactSurvey({ surveyId: mockSurveyId });

    expect(contact.robots).toEqual(noIndexRules);
    expect(contact.alternates).toBeUndefined();
  });

  test("asks search engines not to index a survey that can't be loaded", async () => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new DatabaseError("down"));

    expect((await getMetadataForContactSurvey({ surveyId: mockSurveyId })).robots).toEqual(noIndexRules);
  });
});
