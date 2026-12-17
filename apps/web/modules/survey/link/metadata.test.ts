import { notFound } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { generateSurveySingleUseLinkParams } from "@/lib/utils/single-use-surveys";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getResponseBySingleUseId, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getBasicSurveyMetadata, getSurveyOpenGraphMetadata } from "./lib/metadata-utils";
import {
  getGenericSurveyMetadata,
  getMetadataForContactSurvey,
  getMetadataForInviteSurvey,
  getMetadataForLinkSurvey,
} from "./metadata";

vi.mock("@/modules/survey/link/lib/data", () => ({
  getResponseBySingleUseId: vi.fn(),
  getSurveyWithMetadata: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getRemoveBrandingPermission: vi.fn(),
}));

vi.mock("@/modules/survey/link/lib/workspace", () => ({
  getWorkspaceContextForLinkSurvey: vi.fn(),
}));

// The single-use check runs for real, on real HMAC tokens; see actions.test.ts.
const { KEY } = vi.hoisted(() => ({ KEY: "0123456789abcdef".repeat(4) }));
vi.mock("@/lib/env", () => ({ env: { ENCRYPTION_KEY: KEY, SINGLE_USE_LEGACY_UNSIGNED_UNTIL: undefined } }));
vi.mock("@/lib/constants", async (importOriginal: () => Promise<typeof import("@/lib/constants")>) => ({
  ...(await importOriginal()),
  ENCRYPTION_KEY: KEY,
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
}));

vi.mock("./lib/metadata-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/metadata-utils")>();
  return {
    ...actual,
    getSurveyOpenGraphMetadata: vi.fn(),
    getBasicSurveyMetadata: vi.fn(),
  };
});

// One shared setup for the /s and /c metadata builders, which share the survey-metadata helper.
describe("link-survey metadata", () => {
  const mockSurveyId = "survey-123";
  const mockSurveyName = "Test Survey";
  // Distinct from the page title so the tests can tell which one reaches the social previews.
  const mockOgTitle = "Test Survey | Formbricks";
  const mockDescription = "Please complete this survey.";
  const mockOgImageUrl = "https://example.com/custom-image.png";
  const noIndexRules = {
    index: false,
    follow: true,
    googleBot: { index: false, follow: true, noimageindex: true },
  };
  const answeredWith = (finished: boolean) =>
    vi.mocked(getResponseBySingleUseId).mockReturnValue(() => Promise.resolve({ id: "r1", finished }));

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(notFound).mockImplementation(() => {
      throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
    });
    vi.mocked(getResponseBySingleUseId).mockReturnValue(() => Promise.resolve(null));

    vi.mocked(getBasicSurveyMetadata).mockResolvedValue({
      title: mockSurveyName,
      ogTitle: mockOgTitle,
      description: mockDescription,
      survey: null,
      ogImage: undefined,
    });
    vi.mocked(getSurveyOpenGraphMetadata).mockReturnValue({
      openGraph: {
        title: mockSurveyName,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
        description: "Thanks a lot for your time 🙏",
      },
      twitter: {
        title: mockSurveyName,
        images: ["/api/v1/client/og?brandColor=%2364748b&name=Test%20Survey"],
        description: "Thanks a lot for your time 🙏",
      },
    });
    vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({
      workspace: {
        id: "workspace-123",
        name: "Test Workspace",
        styling: { allowStyleOverwrite: true },
        logo: null,
        logoPlacement: "topLeft",
        linkSurveyBranding: true,
        customHeadScripts: null,
      },
      customCss: null,
      organizationId: "org-123",
      organizationBilling: {
        usageCycleAnchor: new Date(),
        stripeCustomerId: null,
        limits: { workspaces: 3, monthly: { responses: 1500 } },
      },
      brandKitImages: { faviconUrl: null, linkPreviewImageUrl: null },
    });
    vi.mocked(getRemoveBrandingPermission).mockResolvedValue(false);
  });

  test("returns correct metadata for a valid link survey", async () => {
    const mockSurvey = {
      id: mockSurveyId,
      name: mockSurveyName,
      type: "link",
      status: "published",
    } as unknown as Awaited<ReturnType<typeof getSurveyWithMetadata>>;

    vi.mocked(getSurveyWithMetadata).mockResolvedValue(mockSurvey);

    const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

    expect(getSurveyWithMetadata).toHaveBeenCalledWith(mockSurveyId);
    expect(getBasicSurveyMetadata).toHaveBeenCalledWith(mockSurveyId, undefined, mockSurvey, []);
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
    ["the link page", () => getMetadataForLinkSurvey({ surveyId: mockSurveyId })],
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

    const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

      await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

      expect(result.openGraph?.images).toBe(mockOgImageUrl);
    });

    test("ignores the stored images without remove-branding: Formbricks' favicon and the generated card", async () => {
      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

    await expect(getMetadataForLinkSurvey({ surveyId: mockSurveyId })).rejects.toThrow(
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

    await expect(getMetadataForLinkSurvey({ surveyId: mockSurveyId })).rejects.toThrow(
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

    await expect(getMetadataForLinkSurvey({ surveyId: mockSurveyId })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  test("calls notFound for an unknown id, the same way as for a survey that isn't public", async () => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", mockSurveyId));

    await expect(getMetadataForLinkSurvey({ surveyId: mockSurveyId })).rejects.toThrow(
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

    await expect(getMetadataForLinkSurvey({ surveyId: mockSurveyId })).rejects.toBe(error);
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

    const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

    const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId });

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

      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId, ...link });

      expect(result).toEqual({ ...getGenericSurveyMetadata(), ...indexingRules });
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
      expect(getWorkspaceContextForLinkSurvey).not.toHaveBeenCalled();
    });

    test("opened with a valid link is named as usual", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);

      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId, ...link });

      expect(result).toMatchObject({ title: mockSurveyName, ...indexingRules });
    });

    test("opened with a link that has already been answered gets generic metadata, like the actions' not found", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);
      answeredWith(true);

      const result = await getMetadataForLinkSurvey({ surveyId: mockSurveyId, ...link });

      expect(result).toEqual({ ...getGenericSurveyMetadata(), ...indexingRules });
      expect(getResponseBySingleUseId).toHaveBeenCalledWith(mockSurveyId, link.suId);
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("opened with a link whose response is only partly answered is still named, since it resumes", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(singleUseSurvey);
      answeredWith(false);

      const result = await getMetadataForLinkSurvey({
        surveyId: mockSurveyId,
        ...generateSurveySingleUseLinkParams(mockSurveyId, false),
      });

      expect(result).toMatchObject({ title: mockSurveyName, ...indexingRules });
    });
  });

  describe("getMetadataForContactSurvey", () => {
    const contactSurvey = (overrides: Record<string, unknown> = {}) =>
      ({
        id: mockSurveyId,
        name: mockSurveyName,
        workspaceId: "workspace-123",
        type: "link",
        status: "inProgress",
        archivedAt: null,
        ...overrides,
      }) as never;

    test.each([
      ["a draft", { status: "draft" }],
      ["an archived", { status: "completed", archivedAt: new Date("2026-10-01T00:00:00Z") }],
      ["an app", { type: "app" }],
    ])("gives %s survey generic metadata, never its name", async (_label, state) => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(contactSurvey(state));

      expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(
        getGenericSurveyMetadata()
      );
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("gives a survey that can't be loaded generic metadata", async () => {
      vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", mockSurveyId));

      expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(
        getGenericSurveyMetadata()
      );
    });

    test("gives a single-use survey opened without its link generic metadata (ENG-4041)", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(
        contactSurvey({ singleUse: { enabled: true, isEncrypted: false } })
      );

      expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId })).toEqual(
        getGenericSurveyMetadata()
      );
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("names a single-use survey opened with a valid link", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(
        contactSurvey({ singleUse: { enabled: true, isEncrypted: false } })
      );
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);

      expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId, ...link })).toMatchObject({
        title: mockSurveyName,
      });
    });

    test("gives a single-use survey opened with an already answered link generic metadata", async () => {
      vi.mocked(getSurveyWithMetadata).mockResolvedValue(
        contactSurvey({ singleUse: { enabled: true, isEncrypted: false } })
      );
      const link = generateSurveySingleUseLinkParams(mockSurveyId, false);
      answeredWith(true);

      expect(await getMetadataForContactSurvey({ surveyId: mockSurveyId, ...link })).toEqual(
        getGenericSurveyMetadata()
      );
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("names a public survey with the /s robots rules, but without its canonical URL", async () => {
      const survey = contactSurvey();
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
      ["a public survey", () => contactSurvey()],
      [
        "a single-use survey opened without its link",
        () => contactSurvey({ singleUse: { enabled: true, isEncrypted: false } }),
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

  // /i/<token> (spec 5.1, "Page title and link preview").
  describe("getMetadataForInviteSurvey", () => {
    const inviteSurvey = (overrides: Record<string, unknown> = {}) =>
      ({
        id: mockSurveyId,
        name: mockSurveyName,
        workspaceId: "workspace-123",
        type: "link",
        status: "inProgress",
        archivedAt: null,
        ...overrides,
      }) as never;

    test.each([
      ["no survey", null],
      ["an archived survey", inviteSurvey({ archivedAt: new Date() })],
      ["a draft", inviteSurvey({ status: "draft" })],
    ])("gives %s the generic metadata", async (_label, survey) => {
      expect(await getMetadataForInviteSurvey({ survey })).toEqual(getGenericSurveyMetadata());
      expect(getBasicSurveyMetadata).not.toHaveBeenCalled();
    });

    test("names a live invite's survey like /s, without the survey's address or canonical URL", async () => {
      vi.mocked(getSurveyOpenGraphMetadata).mockReturnValue({
        openGraph: { title: mockSurveyName, url: `/s/${mockSurveyId}`, images: ["/og.png"] },
        twitter: { title: mockSurveyName, images: ["/og.png"] },
      });

      const result = await getMetadataForInviteSurvey({ survey: inviteSurvey(), languageCode: "de" });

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

  test("the generic metadata asks search engines not to index the page", () => {
    expect(getGenericSurveyMetadata().robots).toEqual(noIndexRules);
  });
});
