import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceById, getWorkspaceContextForLinkSurvey } from "./workspace";

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

// Mock React cache
vi.mock("react", async () => {
  const actualReact = await vi.importActual("react");
  return {
    ...actualReact,
    cache: vi.fn(<T>(fn: T) => fn),
  };
});

describe("getWorkspaceById", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("should validate inputs", async () => {
    const workspaceId = "test-workspace-id";

    await getWorkspaceById(workspaceId);

    expect(validateInputs).toHaveBeenCalledWith([workspaceId, expect.any(Object)]);
  });

  test("should return workspace data when found", async () => {
    const workspaceId = "test-workspace-id";
    const mockWorkspace = {
      name: "Test Workspace",
      customHeadScripts: null,
      defaultBrandKit: { logo: null, styling: { allowStyleOverwrite: true } },
      organization: { linkSurveyBranding: true },
    };

    vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValueOnce(mockWorkspace);

    const result = await getWorkspaceById(workspaceId);

    // The Workspace default kit's look (ADR-0067) and the organization's branding.
    expect(result).toEqual({
      linkSurveyBranding: true,
      name: "Test Workspace",
      customHeadScripts: null,
      logo: null,
      styling: { allowStyleOverwrite: true },
    });
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: {
        id: workspaceId,
      },
      select: {
        customHeadScripts: true,
        name: true,
        defaultBrandKit: { select: { styling: true, logo: true } },
        organization: { select: { linkSurveyBranding: true } },
      },
    });
  });

  test("should return null when workspace not found", async () => {
    const workspaceId = "nonexistent-workspace-id";

    vi.mocked(prisma.workspace.findUnique).mockResolvedValueOnce(null);

    const result = await getWorkspaceById(workspaceId);

    expect(result).toBeNull();
  });

  test("should throw DatabaseError on Prisma known request error", async () => {
    const workspaceId = "test-workspace-id";
    const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
      code: "P2025",
      clientVersion: "5.0.0",
    });

    vi.mocked(prisma.workspace.findUnique).mockRejectedValueOnce(prismaError);

    await expect(getWorkspaceById(workspaceId)).rejects.toThrow(DatabaseError);
  });

  test("should rethrow non-Prisma errors", async () => {
    const workspaceId = "test-workspace-id";
    const genericError = new Error("Generic error");

    vi.mocked(prisma.workspace.findUnique).mockRejectedValueOnce(genericError);

    await expect(getWorkspaceById(workspaceId)).rejects.toThrow(genericError);
  });
});

const KIT_ID = "clbrandkit00000000000000001";

describe("getWorkspaceContextForLinkSurvey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("should successfully fetch workspace context with all required data", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9j";
    const mockData = {
      id: mockWorkspaceId,
      name: "Test Workspace",
      customHeadScripts: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9k",
      organization: {
        id: "clh1a2b3c4d5e6f7g8h9k",
        linkSurveyBranding: true,
        brandKits: [
          {
            id: KIT_ID,
            styling: { primaryColor: "#000000" },
            logo: { url: "https://example.com/logo.png" },
            logoPlacement: "topCenter",
            customCss: null,
            faviconUrl: "https://example.com/aeg.ico",
            linkPreviewImageUrl: "https://example.com/aeg-preview.png",
          },
        ],
        billing: {
          stripeCustomerId: null,
          limits: {
            monthly: {
              responses: 100,
            },
            workspaces: 3,
          },
          usageCycleAnchor: new Date("2026-01-01T00:00:00.000Z"),
          stripe: null,
        },
      },
    };

    vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue(mockData);

    const result = await getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID);

    expect(result).toEqual({
      workspace: {
        id: mockWorkspaceId,
        name: "Test Workspace",
        styling: { primaryColor: "#000000" },
        logo: { url: "https://example.com/logo.png" },
        logoPlacement: "topCenter",
        linkSurveyBranding: true,
        customHeadScripts: null,
      },
      customCss: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9k",
      organizationBilling: {
        stripeCustomerId: null,
        limits: {
          monthly: { responses: 100 },
          workspaces: 3,
        },
        usageCycleAnchor: new Date("2026-01-01T00:00:00.000Z"),
      },
      brandKitImages: {
        faviconUrl: "https://example.com/aeg.ico",
        linkPreviewImageUrl: "https://example.com/aeg-preview.png",
      },
    });

    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: mockWorkspaceId },
      select: {
        id: true,
        name: true,
        customHeadScripts: true,
        organizationId: true,
        organization: {
          select: {
            id: true,
            linkSurveyBranding: true,
            brandKits: {
              where: { id: KIT_ID },
              select: {
                id: true,
                styling: true,
                logo: true,
                logoPlacement: true,
                customCss: true,
                faviconUrl: true,
                linkPreviewImageUrl: true,
              },
            },
            billing: {
              select: {
                stripeCustomerId: true,
                limits: true,
                usageCycleAnchor: true,
                stripe: true,
              },
            },
          },
        },
      },
    });
  });

  test("should throw ResourceNotFoundError when workspace is not found", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9m";

    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow(
      ResourceNotFoundError
    );
    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow("Workspace");
  });

  test("should throw ResourceNotFoundError when workspace has no organization", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9n";
    const mockData = {
      id: mockWorkspaceId,
      name: "Test Workspace",
      customHeadScripts: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9p",
      organization: null,
    };

    vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue(mockData);

    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow(
      ResourceNotFoundError
    );
    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow("Organization");
  });

  test("should throw ResourceNotFoundError when the kit is not one of the workspace's organization", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9x";
    vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue({
      id: mockWorkspaceId,
      name: "Test Workspace",
      customHeadScripts: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9y",
      organization: {
        id: "clh1a2b3c4d5e6f7g8h9y",
        linkSurveyBranding: true,
        brandKits: [],
        billing: { stripeCustomerId: null, limits: {}, usageCycleAnchor: null, stripe: null },
      },
    } as never);

    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow("BrandKit");
  });

  test("should throw DatabaseError on Prisma error", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9q";
    const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
      code: "P2025",
      clientVersion: "5.0.0",
    });

    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(prismaError);

    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow(DatabaseError);
    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow("Database error");
  });

  test("should rethrow non-Prisma errors", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9r";
    const genericError = new Error("Generic error");

    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(genericError);

    await expect(getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID)).rejects.toThrow(genericError);
  });

  test("should handle workspace with minimal data", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9s";
    const mockData = {
      id: mockWorkspaceId,
      name: "Minimal Workspace",
      customHeadScripts: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9u",
      organization: {
        id: "clh1a2b3c4d5e6f7g8h9u",
        linkSurveyBranding: false,
        brandKits: [
          {
            id: KIT_ID,
            styling: null,
            logo: null,
            customCss: null,
            faviconUrl: null,
            linkPreviewImageUrl: null,
          },
        ],
        billing: {
          stripeCustomerId: null,
          limits: {
            monthly: {
              responses: 100,
            },
            workspaces: 3,
          },
          usageCycleAnchor: new Date("2026-01-01T00:00:00.000Z"),
          stripe: null,
        },
      },
    };

    vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue(mockData);

    const result = await getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID);

    expect(result).toEqual({
      workspace: {
        id: mockWorkspaceId,
        name: "Minimal Workspace",
        styling: null,
        logo: null,
        linkSurveyBranding: false,
        customHeadScripts: null,
      },
      customCss: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9u",
      organizationBilling: {
        stripeCustomerId: null,
        limits: {
          monthly: { responses: 100 },
          workspaces: 3,
        },
        usageCycleAnchor: new Date("2026-01-01T00:00:00.000Z"),
      },
      brandKitImages: { faviconUrl: null, linkPreviewImageUrl: null },
    });
  });
  test("keeps the stored custom CSS off the workspace object that client components receive", async () => {
    const mockWorkspaceId = "clh1a2b3c4d5e6f7g8h9v";
    const storedCustomCss = {
      light: {
        source: ".a { color: red }",
        compiled: "@layer fb-workspace { #fbjs .a { color: red !important } }",
      },
      dark: null,
      processorVersion: 1,
    };
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      id: mockWorkspaceId,
      name: "Styled Workspace",
      customHeadScripts: null,
      organizationId: "clh1a2b3c4d5e6f7g8h9w",
      organization: {
        id: "clh1a2b3c4d5e6f7g8h9w",
        linkSurveyBranding: true,
        brandKits: [
          {
            id: KIT_ID,
            styling: null,
            logo: null,
            customCss: storedCustomCss,
            faviconUrl: null,
            linkPreviewImageUrl: null,
          },
        ],
        billing: { stripeCustomerId: null, limits: {}, usageCycleAnchor: null, stripe: null },
      },
    } as unknown as Awaited<ReturnType<typeof prisma.workspace.findUnique>>);

    const result = await getWorkspaceContextForLinkSurvey(mockWorkspaceId, KIT_ID);

    // `workspace` is passed whole to client components (SurveyClientWrapper, SurveyInactive, PinScreen),
    // so the source-carrying stored value must live beside it, never inside it.
    expect(result.customCss).toEqual(storedCustomCss);
    expect(result.workspace).not.toHaveProperty("customCss");
  });
});
