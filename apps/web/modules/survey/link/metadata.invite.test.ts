import {
  metadataSurvey,
  mockDescription,
  mockSurveyId,
  mockSurveyName,
  noIndexRules,
} from "./__mocks__/metadata-setup";
import { describe, expect, test, vi } from "vitest";
import { getBasicSurveyMetadata, getSurveyOpenGraphMetadata } from "./lib/metadata-utils";
import { getGenericSurveyMetadata, getMetadataForInviteSurvey } from "./metadata";

// /i/<token> (spec 5.1, "Page title and link preview").
describe("getMetadataForInviteSurvey", () => {
  test.each([
    ["no survey", null],
    ["an archived survey", metadataSurvey({ archivedAt: new Date() })],
    ["a draft", metadataSurvey({ status: "draft" })],
  ])("gives %s the generic metadata", async (_label, survey) => {
    expect(await getMetadataForInviteSurvey({ survey })).toEqual(getGenericSurveyMetadata());
    expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
  });

  test("names a live invite's survey like /s, without the survey's address or canonical URL", async () => {
    vi.mocked(getSurveyOpenGraphMetadata).mockReturnValue({
      openGraph: { title: mockSurveyName, url: `/s/${mockSurveyId}`, images: ["/og.png"] },
      twitter: { title: mockSurveyName, images: ["/og.png"] },
    });

    const result = await getMetadataForInviteSurvey({ survey: metadataSurvey(), languageCode: "de" });

    expect(result).toMatchObject({
      title: mockSurveyName,
      description: mockDescription,
      robots: noIndexRules,
    });
    expect(result.openGraph).toEqual({
      title: mockSurveyName,
      images: ["/og.png"],
      description: mockDescription,
    });
    expect(result.alternates).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(mockSurveyId);
  });
});
