import {
  answeredWith,
  mockDescription,
  mockOgImageUrl,
  mockOgTitle,
  mockSurveyId,
  mockSurveyName,
  noIndexRules,
} from "./__mocks__/metadata-setup";
import { notFound } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { generateSurveySingleUseLinkParams } from "@/lib/utils/single-use-surveys";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getResponseBySingleUseId, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { surveyLinkOf } from "@/modules/survey/link/lib/test-utils";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getBasicSurveyMetadata, getSurveyOpenGraphMetadata } from "./lib/metadata-utils";
import { getGenericSurveyMetadata, getMetadataForContactSurvey, getMetadataForLinkSurvey } from "./metadata";

describe("link-survey metadata", () => {
  test("returns correct metadata for a valid link survey", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);

    const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

    expect(getSurveyWithMetadata).toHaveBeenCalledWith(mockSurveyId);
    // The survey with its Survey link's settings, which the trigger keeps equal to the survey's own.
    expect(getBasicSurveyMetadata).toHaveBeenCalledWith(
      mockSurveyId,
      undefined,
      expect.objectContaining(mockSurvey),
      []
    );
    expect(getSurveyOpenGraphMetadata).toHaveBeenCalledWith(mockSurveyId, mockOgTitle, undefined);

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
      alternates: {
        canonical: `/s/${mockSurveyId}`,
      },
      robots: noIndexRules,
    });
  });

  test.each([
    ["the link page", () => getMetadataForLinkSurvey({ linkId: mockSurveyId })],
    ["the contact page", () => getMetadataForContactSurvey({ surveyId: mockSurveyId })],
  ])("drops the Formbricks title template on %s when Remove Branding is on", async (_, getMetadata) => {
    vi.mocked(getSurveyWithMetadata).mockResolvedValue({
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>);
    const context = await getWorkspaceContextForLinkSurvey("workspace-123", "kit-123");
    vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({
      ...context,
      workspace: { ...context.workspace, linkSurveyBranding: false },
    });

    const result = await getMetadata();

    expect(result.title).toEqual({ absolute: mockSurveyName });
  });

  test("returns correct metadata with custom ogImage", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);
    vi.mocked(getBasicSurveyMetadata).mockResolvedValue({
      title: mockSurveyName,
      ogTitle: mockOgTitle,
      description: mockDescription,
      survey: null,
      ogImage: mockOgImageUrl,
    });

    const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

    expect(result.openGraph?.images).toEqual(mockOgImageUrl);
    expect(result.twitter?.images).toEqual(mockOgImageUrl);
  });

  // Pins how the link page's metadata takes the survey's look (ENG-7659).
  test.each([
    { allowStyleOverwrite: false, overwriteThemeStyling: true, brandColor: "#111111" },
    { allowStyleOverwrite: true, overwriteThemeStyling: false, brandColor: "#111111" },
    { allowStyleOverwrite: true, overwriteThemeStyling: true, brandColor: "#222222" },
  ])(
    "takes the brand color $brandColor with survey-level styling allowed=$allowStyleOverwrite, used=$overwriteThemeStyling",
    async ({ allowStyleOverwrite, overwriteThemeStyling, brandColor }) => {
      const context = await getWorkspaceContextForLinkSurvey("workspace-123", "kit-123");
      vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({
        ...context,
        workspace: {
          ...context.workspace,
          styling: { allowStyleOverwrite, brandColor: { light: "#111111" } },
        },
      });
      vi.mocked(getSurveyWithMetadata).mockResolvedValue({
        id: mockSurveyId,
        name: mockSurveyName,
        type: "link",
        status: "published",
        styling: { overwriteThemeStyling, brandColor: { light: "#222222" } },
      } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>);

      await getMetadataForLinkSurvey({ linkId: mockSurveyId });

      expect(getSurveyOpenGraphMetadata).toHaveBeenCalledWith(mockSurveyId, mockOgTitle, brandColor);
    }
  );

  describe("the survey's brand kit images (ENG-7667)", () => {
    const kitFavicon = "https://example.com/aeg.ico";
    const kitPreviewImage = "https://example.com/aeg-preview.png";

    beforeEach(async () => {
      const context = await getWorkspaceContextForLinkSurvey("workspace-123", "kit-123");
      vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({
        ...context,
        brandKitImages: { faviconUrl: kitFavicon, linkPreviewImageUrl: kitPreviewImage },
      });
      vi.mocked(getSurveyWithMetadata).mockResolvedValue({
        id: mockSurveyId,
        name: mockSurveyName,
        type: "link",
        status: "published",
        workspaceId: "workspace-123",
        brandKitId: "kit-123",
      } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>);
    });

    test("shows the kit's favicon and link preview image on a plan that can remove branding", async () => {
      vi.mocked(getRemoveBrandingPermission).mockResolvedValue(true);

      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

      expect(getWorkspaceContextForLinkSurvey).toHaveBeenCalledWith("workspace-123", "kit-123");
      expect(getRemoveBrandingPermission).toHaveBeenCalledWith("org-123");
      expect(result.icons).toBe(kitFavicon);
      expect(result.openGraph?.images).toBe(kitPreviewImage);
      expect(result.twitter?.images).toBe(kitPreviewImage);
    });

    test("keeps the survey's own preview image over the kit's", async () => {
      vi.mocked(getRemoveBrandingPermission).mockResolvedValue(true);
      vi.mocked(getBasicSurveyMetadata).mockResolvedValue({
        title: mockSurveyName,
        ogTitle: mockOgTitle,
        description: mockDescription,
        survey: null,
        ogImage: mockOgImageUrl,
      });

      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

      expect(result.openGraph?.images).toBe(mockOgImageUrl);
    });

    test("ignores the stored images without remove-branding: Formbricks' favicon and the generated card", async () => {
      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

      expect(result.icons).toBeUndefined();
      expect(result.openGraph?.images).toEqual(["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"]);
    });
  });

  test("calls notFound when survey type is not link", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "app",
      status: "published",
    };

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(
      mockSurvey as Awaited<ReturnType<typeof getSurveyWithMetadata>>
    );

    await expect(getMetadataForLinkSurvey({ linkId: mockSurveyId })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  test("calls notFound when survey status is draft", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "draft",
    } as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);

    await expect(getMetadataForLinkSurvey({ linkId: mockSurveyId })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  test("calls notFound when survey is archived", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "completed",
      archivedAt: new Date("2026-10-01T00:00:00Z"),
    } as never;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);

    await expect(getMetadataForLinkSurvey({ linkId: mockSurveyId })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  test("calls notFound for an unknown id, the same way as for a survey that isn't public", async () => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", mockSurveyId));

    await expect(getMetadataForLinkSurvey({ linkId: mockSurveyId })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
    expect(notFound).toHaveBeenCalled();
  });

  // ENG-8217: a database outage must not read as "survey not found".
  test.each([
    ["a database error", new DatabaseError("connection lost")],
    ["a connection pool timeout", new Error("timeout exceeded when trying to connect")],
  ])("rethrows %s instead of calling notFound", async (_label, error) => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(error);

    await expect(getMetadataForLinkSurvey({ linkId: mockSurveyId })).rejects.toBe(error);
    expect(notFound).not.toHaveBeenCalled();
  });

  test("handles metadata without openGraph property", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);
    vi.mocked(getSurveyOpenGraphMetadata).mockReturnValue({
      twitter: {
        title: mockSurveyName,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
        description: "Thanks a lot for your time 🙏",
      },
    });

    const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

    expect(result).toEqual({
      title: mockSurveyName,
      description: mockDescription,
      twitter: {
        title: mockSurveyName,
        description: mockDescription,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
      },
      alternates: {
        canonical: `/s/${mockSurveyId}`,
      },
      robots: noIndexRules,
    });
  });

  test("handles metadata without twitter property", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);
    vi.mocked(getSurveyOpenGraphMetadata).mockReturnValue({
      openGraph: {
        title: mockSurveyName,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
        description: "Thanks a lot for your time 🙏",
      },
    });

    const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId });

    expect(result).toEqual({
      title: mockSurveyName,
      description: mockDescription,
      openGraph: {
        title: mockSurveyName,
        description: mockDescription,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
      },
      alternates: {
        canonical: `/s/${mockSurveyId}`,
      },
      robots: noIndexRules,
    });
  });

  describe("a single-use survey (ENG-4041)", () => {
    const singleUseSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "inProgress",
      archivedAt: null,
      singleUse: { enabled: true, isEncrypted: false },
    } as never;
    const indexingRules = {
      alternates: { canonical: `/s/${mockSurveyId}` },
      robots: noIndexRules,
    };

    test.each([
      ["no link", {}],
      ["a forged token", { suId: "invitee-1", suToken: "0".repeat(64) }],
      ["a repeated suId", { suId: ["invitee-1", "invitee-2"], suToken: "0".repeat(64) }],
    ])("opened with %s gets generic metadata that never names it, and stays unindexed", async (_l, link) => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);

      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId, ...link });

      expect(result).toEqual({ ...getGenericSurveyMetadata(), ...indexingRules });
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
      expect(getWorkspaceContextForLinkSurvey).not.toHaveBeenCalled();
    });

    test("opened with a valid link is named as usual", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);

      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId, ...link });

      expect(result).toMatchObject({ title: mockSurveyName, ...indexingRules });
    });

    test("opened with a link that has already been answered gets generic metadata, like the actions' not found", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);
      answeredWith(true);

      const result = await getMetadataForLinkSurvey({ linkId: mockSurveyId, ...link });

      expect(result).toEqual({ ...getGenericSurveyMetadata(), ...indexingRules });
      expect(getResponseBySingleUseId).toHaveBeenCalledWith(mockSurveyId, link.suId);
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("opened with a link whose response is only partly answered is still named, since it resumes", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      answeredWith(false);

      const result = await getMetadataForLinkSurvey({
        linkId: mockSurveyId,
        ...generateSurveySingleUseLinkParams(mockSurveyId, false),
      });

      expect(result).toMatchObject({ title: mockSurveyName, ...indexingRules });
    });
  });

  describe("opened through another Link of the survey", () => {
    const NEWSLETTER_ID = "newsletterlink00000000001";
    const openNewsletter = (overrides: Record<string, unknown> = {}) => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue({
        id: mockSurveyId,
        name: mockSurveyName,
        type: "link",
        status: "inProgress",
        archivedAt: null,
      } as never);
      vi.mocked(prisma.distribution.findMany).mockResolvedValue([
        { ...surveyLinkOf({ id: mockSurveyId }), id: NEWSLETTER_ID, isSurveyLink: false, ...overrides },
      ] as never);
      return getMetadataForLinkSurvey({ linkId: NEWSLETTER_ID });
    };

    test("its own address is the canonical one and the preview's", async () => {
      const result = await openNewsletter();

      expect(result.alternates).toEqual({ canonical: `/s/${NEWSLETTER_ID}` });
      expect(getSurveyOpenGraphMetadata).toHaveBeenCalledWith(NEWSLETTER_ID, mockOgTitle, undefined);
    });

    test("an invite-only Link opened without an invite never names the survey", async () => {
      const result = await openNewsletter({ access: "invite_only" });

      expect(result).toMatchObject({ title: getGenericSurveyMetadata().title });
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });
  });

  test("the generic metadata asks search engines not to index the page", () => {
    expect(getGenericSurveyMetadata().robots).toEqual(noIndexRules);
  });
});
