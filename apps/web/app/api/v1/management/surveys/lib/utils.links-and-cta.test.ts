import { baseSurveyData, mockOrganization } from "./__mocks__/utils-setup";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { TSurvey } from "@formbricks/types/surveys/types";
import { responses } from "@/app/lib/api/response";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { checkFeaturePermissions } from "./utils";

describe("checkFeaturePermissions", () => {
  vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);

  afterEach(() => {
    vi.clearAllMocks();
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
  });

  // ENG-3891: links in rich text are external URLs too.
  test("should return forbiddenResponse when the welcome card gains a link without permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const surveyData = {
      ...baseSurveyData,
      welcomeCard: {
        ...baseSurveyData.welcomeCard,
        enabled: true,
        headline: { default: "Hi" },
        subheader: { default: '<p><a href="https://example.com/terms">Terms</a></p>' },
      },
    };
    const oldSurvey = {
      welcomeCard: baseSurveyData.welcomeCard,
      blocks: [],
      endings: [],
    } as unknown as TSurvey;
    const result = await checkFeaturePermissions(surveyData, mockOrganization, oldSurvey);
    expect(result?.status).toBe(403);
  });

  test("should allow keeping an existing rich-text link without permission (grandfathering)", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const welcomeCard = {
      ...baseSurveyData.welcomeCard,
      enabled: true,
      headline: { default: "Hi" },
      subheader: { default: '<p><a href="https://example.com/terms">Terms</a></p>' },
    };
    const surveyData = { ...baseSurveyData, welcomeCard };
    const oldSurvey = { welcomeCard, blocks: [], endings: [] } as unknown as TSurvey;
    const result = await checkFeaturePermissions(surveyData, mockOrganization, oldSurvey);
    expect(result).toBeNull();
  });

  test("should allow ending buttonLink when permission is granted", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    const surveyData = {
      ...baseSurveyData,
      endings: [
        {
          id: "ending1",
          type: "endScreen" as const,
          headline: { default: "Thanks" },
          subheader: { default: "" },
          buttonLink: "https://example.com",
          buttonLabel: { default: "Click" },
        },
      ],
    };
    const result = await checkFeaturePermissions(surveyData, mockOrganization);
    expect(result).toBeNull();
  });

  // External URLs - CTA external button tests
  test("should return forbiddenResponse when adding CTA with external button without permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const surveyData = {
      ...baseSurveyData,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://example.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
    };
    const result = await checkFeaturePermissions(
      surveyData as Parameters<typeof checkFeaturePermissions>[0],
      mockOrganization
    );
    expect(result).toBeInstanceOf(Response);
    expect(result?.status).toBe(403);
    expect(responses.forbiddenResponse).toHaveBeenCalledWith(
      "External URLs are not enabled for this organization. Upgrade to use external CTA buttons."
    );
  });

  test("should return forbiddenResponse when changing CTA external button URL without permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const surveyData = {
      ...baseSurveyData,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://new-url.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
    };
    const oldSurvey = {
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://old-url.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
      endings: [],
    } as unknown as TSurvey;
    const result = await checkFeaturePermissions(
      surveyData as Parameters<typeof checkFeaturePermissions>[0],
      mockOrganization,
      oldSurvey
    );
    expect(result).toBeInstanceOf(Response);
    expect(result?.status).toBe(403);
  });

  test("should allow keeping existing CTA external button without permission (grandfathering)", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const surveyData = {
      ...baseSurveyData,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://existing-url.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
    };
    const oldSurvey = {
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://existing-url.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
      endings: [],
    } as unknown as TSurvey;
    const result = await checkFeaturePermissions(
      surveyData as Parameters<typeof checkFeaturePermissions>[0],
      mockOrganization,
      oldSurvey
    );
    expect(result).toBeNull();
  });

  test("should allow CTA external button when permission is granted", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    const surveyData = {
      ...baseSurveyData,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://example.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
    };
    const result = await checkFeaturePermissions(
      surveyData as Parameters<typeof checkFeaturePermissions>[0],
      mockOrganization
    );
    expect(result).toBeNull();
  });

  test("should return forbiddenResponse when switching CTA from internal to external without permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const surveyData = {
      ...baseSurveyData,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://example.com",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
    };
    const oldSurvey = {
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "cta1",
              type: TSurveyElementTypeEnum.CTA,
              headline: { default: "CTA" },
              required: false,
              buttonExternal: false,
              buttonUrl: "",
              ctaButtonLabel: { default: "Click" },
            },
          ],
          buttonLabel: { default: "Next" },
        },
      ],
      endings: [],
    } as unknown as TSurvey;
    const result = await checkFeaturePermissions(
      surveyData as Parameters<typeof checkFeaturePermissions>[0],
      mockOrganization,
      oldSurvey
    );
    expect(result).toBeInstanceOf(Response);
    expect(result?.status).toBe(403);
  });
});
