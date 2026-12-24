import { asRow } from "./__mocks__/service-setup";
import { createId } from "@paralleldrive/cuid2";
import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, WidgetPlacement } from "@formbricks/database/prisma";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import {
  lookupAuthorizedOrganizationIds,
  lookupAuthorizedWorkspaceIds,
} from "@/lib/authorization/resource-list";
import { ITEMS_PER_PAGE } from "../constants";
import {
  getUserWorkspaces,
  getUserWorkspacesByOrganizationIds,
  getWorkspace,
  getWorkspaces,
} from "./service";

describe("Workspace Service", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("getWorkspace should return a workspace when it exists", async () => {
    const mockWorkspace = {
      id: createId(),
      name: "Test Workspace",
      organizationId: createId(),
      createdAt: new Date(),
      updatedAt: new Date(),
      languages: ["en"],
      recontactDays: 0,
      linkSurveyBranding: true,
      inAppSurveyBranding: true,
      config: {
        channel: null,
        industry: null,
      },
      placement: WidgetPlacement.bottomRight,
      clickOutsideClose: true,
      overlay: "none",
      styling: {
        allowStyleOverwrite: true,
      },
      logo: null,
      brandColor: null,
      highlightBorderColor: null,
    };

    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(asRow(mockWorkspace));

    const result = await getWorkspace(mockWorkspace.id);

    expect(result).toEqual(mockWorkspace);
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: {
        id: mockWorkspace.id,
      },
      select: expect.any(Object),
    });
  });

  test("getWorkspace should return null when workspace does not exist", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    const result = await getWorkspace(createId());

    expect(result).toBeNull();
  });

  test("getWorkspace should throw DatabaseError when prisma throws", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
      code: "P2002",
      clientVersion: "5.0.0",
    });
    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(prismaError);

    await expect(getWorkspace(createId())).rejects.toThrow(DatabaseError);
  });

  test("getUserWorkspaces should return workspaces for admin user", async () => {
    const userId = createId();
    const organizationId = createId();
    const mockWorkspaces = [
      {
        id: createId(),
        name: "Test Workspace 1",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
      {
        id: createId(),
        name: "Test Workspace 2",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
    ];

    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([organizationId]);
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(mockWorkspaces.map(({ id }) => id));

    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces.map(asRow));

    const result = await getUserWorkspaces(userId, organizationId);

    expect(result).toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: mockWorkspaces.map(({ id }) => id) },
        organizationId,
      },
      select: expect.any(Object),
      take: undefined,
      skip: undefined,
    });
  });

  test("getUserWorkspaces should return workspaces for member user", async () => {
    const userId = createId();
    const organizationId = createId();
    const mockWorkspaces = [
      {
        id: createId(),
        name: "Test Workspace 1",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
    ];

    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([organizationId]);
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(mockWorkspaces.map(({ id }) => id));

    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces.map(asRow));

    const result = await getUserWorkspaces(userId, organizationId);

    expect(result).toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: mockWorkspaces.map(({ id }) => id) },
        organizationId,
      },
      select: expect.any(Object),
      take: undefined,
      skip: undefined,
    });
  });

  test("getUserWorkspacesByOrganizationIds resolves only authoritative workspace ids in the organizations", async () => {
    const userId = createId();
    const orgManager = createId();
    const orgBilling = createId();

    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["workspace-1"]);
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([]);

    await getUserWorkspacesByOrganizationIds([orgManager, orgBilling], userId);

    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["workspace-1"] },
        organizationId: { in: [orgManager, orgBilling] },
      },
      select: { id: true },
    });
  });

  test("getUserWorkspaces does not widen a billing user's empty SpiceDB workspace list", async () => {
    const userId = createId();
    const organizationId = createId();

    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([organizationId]);
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue([]);
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([]);

    await getUserWorkspaces(userId, organizationId);

    // SpiceDB's workspace.read excludes billing, so no role-name SQL branch can accidentally widen it.
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [] },
        organizationId,
      },
      select: expect.any(Object),
      take: undefined,
      skip: undefined,
    });
  });

  test("getUserWorkspaces should throw ValidationError when user is not a member of organization", async () => {
    const userId = createId();
    const organizationId = createId();

    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([]);
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue([]);

    await expect(getUserWorkspaces(userId, organizationId)).rejects.toThrow(ValidationError);
  });

  test("getUserWorkspaces should handle pagination", async () => {
    const userId = createId();
    const organizationId = createId();
    const mockWorkspaces = [
      {
        id: createId(),
        name: "Test Workspace 1",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
    ];

    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue([organizationId]);
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(mockWorkspaces.map(({ id }) => id));

    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces.map(asRow));

    const page = 2;
    const result = await getUserWorkspaces(userId, organizationId, page);

    expect(result).toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: mockWorkspaces.map(({ id }) => id) },
        organizationId,
      },
      select: expect.any(Object),
      take: ITEMS_PER_PAGE,
      skip: ITEMS_PER_PAGE * (page - 1),
    });
  });

  test("getWorkspaces should return all workspaces for an organization", async () => {
    const organizationId = createId();
    const mockWorkspaces = [
      {
        id: createId(),
        name: "Test Workspace 1",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
      {
        id: createId(),
        name: "Test Workspace 2",
        organizationId,
        createdAt: new Date(),
        updatedAt: new Date(),
        languages: ["en"],
        recontactDays: 0,
        linkSurveyBranding: true,
        inAppSurveyBranding: true,
        config: {
          channel: null,
          industry: null,
        },
        placement: WidgetPlacement.bottomRight,
        clickOutsideClose: true,
        overlay: "none",
        styling: {
          allowStyleOverwrite: true,
        },
        logo: null,
        brandColor: null,
        highlightBorderColor: null,
      },
    ];

    vi.mocked(prisma.workspace.findMany).mockResolvedValue(mockWorkspaces.map(asRow));

    const result = await getWorkspaces(organizationId);

    expect(result).toEqual(mockWorkspaces);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: {
        organizationId,
      },
      select: expect.any(Object),
      take: undefined,
      skip: undefined,
    });
  });
});
