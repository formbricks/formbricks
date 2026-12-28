import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TOrganizationBilling } from "@formbricks/types/organizations";
import { getOrganizationBillingByWorkspaceId } from "./organization";

vi.mock("@formbricks/database", () => ({
  prisma: {
    organization: {
      findFirst: vi.fn(),
    },
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

describe("getOrganizationBillingByWorkspaceId", () => {
  const workspaceId = "ws-123";
  const mockBillingData: TOrganizationBilling = {
    limits: {
      monthly: { responses: 0 },
      workspaces: 3,
    },
    usageCycleAnchor: new Date(),
    stripeCustomerId: "mock-stripe-customer-id",
  };

  test("returns billing when organization is found", async () => {
    vi.mocked(prisma.organization.findFirst).mockResolvedValue({
      billing: mockBillingData,
    } as unknown as Awaited<ReturnType<typeof prisma.organization.findFirst>>);
    const result = await getOrganizationBillingByWorkspaceId(workspaceId);
    expect(result).toEqual(mockBillingData);
    expect(prisma.organization.findFirst).toHaveBeenCalledWith({
      where: {
        workspaces: {
          some: {
            id: workspaceId,
          },
        },
      },
      select: {
        billing: {
          select: {
            stripeCustomerId: true,
            limits: true,
            usageCycleAnchor: true,
            stripe: true,
          },
        },
      },
    });
  });

  test("returns null when organization is not found", async () => {
    vi.mocked(prisma.organization.findFirst).mockResolvedValueOnce(null);
    const result = await getOrganizationBillingByWorkspaceId(workspaceId);
    expect(result).toBeNull();
  });

  test("logs error and returns null on exception", async () => {
    const error = new Error("db error");
    vi.mocked(prisma.organization.findFirst).mockRejectedValueOnce(error);
    const result = await getOrganizationBillingByWorkspaceId(workspaceId);
    expect(result).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) },
      "Failed to get organization billing by workspace ID"
    );
  });
});
