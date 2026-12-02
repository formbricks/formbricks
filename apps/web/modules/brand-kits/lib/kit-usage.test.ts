import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { BrandKitNotFoundError, DefaultBrandKitOwnerChangedError } from "./kit-errors";
import { setOrganizationDefaultBrandKit } from "./kit-usage";

vi.mock("server-only", () => ({}));

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  brandKit: { findFirst: vi.fn() },
  organization: { update: vi.fn() },
}));

vi.mock("@formbricks/database", () => ({
  prisma: { $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)) },
}));

const ORG_ID = "clorg11111111111111111111";
const KIT_ID = "clkit11111111111111111111";
const PREVIOUS_ID = "clkit22222222222222222222";
const READ_AT = new Date("2026-12-01T10:00:00.000Z");

// The row lock and the trigger interplay run against real PostgreSQL in kit-settings.integration.test.ts.
describe("setOrganizationDefaultBrandKit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(((callback: (client: typeof tx) => unknown) =>
      callback(tx)) as never);
    tx.$queryRaw.mockResolvedValue([{ defaultBrandKitId: PREVIOUS_ID, updatedAt: READ_AT }]);
    tx.brandKit.findFirst.mockResolvedValue({ id: KIT_ID });
  });

  test("without a precondition sets the kit and says which it replaced", async () => {
    expect(await setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).toEqual({ previousBrandKitId: PREVIOUS_ID });
    expect(tx.organization.update).toHaveBeenCalledWith({
      where: { id: ORG_ID },
      data: { defaultBrandKitId: KIT_ID },
      select: { id: true },
    });
  });

  test("with the updatedAt the caller read, writes", async () => {
    await setOrganizationDefaultBrandKit(ORG_ID, KIT_ID, new Date(READ_AT));

    expect(tx.organization.update).toHaveBeenCalled();
  });

  test("an organization changed since the caller's read throws, writing nothing", async () => {
    const expected = new Date("2026-12-01T09:00:00.000Z");
    const write = setOrganizationDefaultBrandKit(ORG_ID, KIT_ID, expected);

    await expect(write).rejects.toBeInstanceOf(DefaultBrandKitOwnerChangedError);
    await expect(write).rejects.toMatchObject({
      owner: "organization",
      expectedUpdatedAt: expected,
      currentUpdatedAt: READ_AT,
    });
    expect(tx.brandKit.findFirst).not.toHaveBeenCalled();
    expect(tx.organization.update).not.toHaveBeenCalled();
  });

  test("an unknown organization or kit throws not found", async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).rejects.toBeInstanceOf(
      BrandKitNotFoundError
    );

    tx.brandKit.findFirst.mockResolvedValueOnce(null);
    await expect(setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).rejects.toBeInstanceOf(
      BrandKitNotFoundError
    );
    expect(tx.organization.update).not.toHaveBeenCalled();
  });
});
