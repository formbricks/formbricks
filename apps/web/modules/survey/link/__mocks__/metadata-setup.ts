import { notFound } from "next/navigation";
import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getResponseBySingleUseId, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { surveyLinkOf } from "@/modules/survey/link/lib/test-utils";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getBasicSurveyMetadata, getSurveyOpenGraphMetadata } from "../lib/metadata-utils";

vi.mock("@/modules/survey/link/lib/data", () => ({
  getResponseBySingleUseId: vi.fn(),
  getSurveyWithMetadata: vi.fn(),
}));

// The link entry decision finds the Survey link the trigger keeps for the mocked survey (see below).
vi.mock("@formbricks/database", () => ({ prisma: { distribution: { findMany: vi.fn() } } }));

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

vi.mock("../lib/metadata-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/metadata-utils")>();
  return {
    ...actual,
    getSurveyOpenGraphMetadata: vi.fn(),
    getBasicSurveyMetadata: vi.fn(),
  };
});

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
  // Each survey has its Survey link, with the survey's link settings, as the trigger keeps it. Read through
  // the loader's implementation, not the mock, so the loader's calls stay the code's own.
  vi.mocked(prisma.distribution.findMany).mockImplementation((async () => {
    const survey = await vi
      .mocked(getSurveyWithMetadata)
      .getMockImplementation()?.(mockSurveyId)
      .catch((error: unknown) => {
        if (error instanceof ResourceNotFoundError) return null;
        throw error;
      });
    return survey ? [surveyLinkOf(survey)] : [];
  }) as never);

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

const metadataSurvey = (overrides: Record<string, unknown> = {}) =>
  ({
    id: mockSurveyId,
    name: mockSurveyName,
    workspaceId: "workspace-123",
    type: "link",
    status: "inProgress",
    archivedAt: null,
    ...overrides,
  }) as never;

export {
  mockSurveyId,
  mockSurveyName,
  mockOgTitle,
  mockDescription,
  mockOgImageUrl,
  noIndexRules,
  answeredWith,
  metadataSurvey,
};
