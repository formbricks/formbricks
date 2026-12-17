import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import { BrandKitNotUsableError } from "./kit-errors";
import { lockBrandKitForUse, lockBrandKitsForUse } from "./kit-use";

vi.mock("server-only", () => ({}));

const KIT_ID = "clkit11111111111111111111";
const WORKSPACE_ID = "clws111111111111111111111";

const tx = { $queryRaw: vi.fn() };
const lock = () =>
  lockBrandKitForUse(tx, {
    brandKitId: KIT_ID,
    workspaceId: WORKSPACE_ID,
  });

// The share lock and its interplay with a narrowing save run against PostgreSQL in kit-use.integration.test.ts.
describe("lockBrandKitForUse", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("a kit of the workspace's organization, available there, may be used", async () => {
    tx.$queryRaw.mockResolvedValueOnce([{ id: KIT_ID }]).mockResolvedValueOnce([{ id: KIT_ID }]);

    await expect(lock()).resolves.toBeUndefined();
  });

  test("an unknown kit, or one of another organization, is not found", async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);

    const use = lock();
    await expect(use).rejects.toBeInstanceOf(BrandKitNotUsableError);
    await expect(use).rejects.toMatchObject({
      reason: "not_found",
      brandKitId: KIT_ID,
      message: "Brand kit not found",
    });
  });

  test("a kit not available in the workspace is not available, a 403", async () => {
    tx.$queryRaw.mockResolvedValueOnce([{ id: KIT_ID }]).mockResolvedValueOnce([]);

    const use = lock();
    await expect(use).rejects.toBeInstanceOf(AuthorizationError);
    await expect(use).rejects.toMatchObject({
      reason: "not_available",
      message: "This brand kit is not available in this workspace",
    });
  });
});

describe("lockBrandKitsForUse", () => {
  const OTHER_KIT = "clkit22222222222222222222";
  const FOREIGN_KIT = "clkit33333333333333333333";

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("locks every kit with one statement and reads their availability with one more, giving each kit its verdict", async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: KIT_ID }, { id: OTHER_KIT }])
      .mockResolvedValueOnce([{ id: KIT_ID }]);

    const verdicts = await lockBrandKitsForUse(tx, {
      brandKitIds: [OTHER_KIT, FOREIGN_KIT, KIT_ID, OTHER_KIT],
      workspaceId: WORKSPACE_ID,
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(Object.fromEntries(verdicts)).toEqual({
      [KIT_ID]: "usable",
      [OTHER_KIT]: "not_available",
      [FOREIGN_KIT]: "not_found",
    });
  });

  test("no kit reads nothing", async () => {
    expect((await lockBrandKitsForUse(tx, { brandKitIds: [], workspaceId: WORKSPACE_ID })).size).toBe(0);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
