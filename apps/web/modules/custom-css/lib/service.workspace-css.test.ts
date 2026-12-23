import { processedOk, stored, syntaxError } from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import type { TCustomCssInput, TCustomCssStored } from "@formbricks/types/custom-css";
import { ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { cache } from "@/lib/cache";
import { invalidateBrandKitCaches } from "@/modules/brand-kits/lib/kit-cache";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { processCustomCss } from "@/modules/custom-css/processor";
import { getCustomCssPlanAllowed } from "./access";
import {
  getWorkspaceCustomCssRecord,
  invalidateCustomCssCaches,
  isSameStoredCustomCss,
  resolveCopiedSurveyCustomCss,
  updateWorkspaceCustomCss,
} from "./service";

describe("updateWorkspaceCustomCss", () => {
  const tx = {
    $queryRaw: vi.fn(),
    brandKit: { update: vi.fn() },
  };
  /**
   * What the save reads before processing, and what it finds once the row is locked: the CSS of the
   * workspace's default kit (ADR-0067).
   */
  const givenStored = (value: TCustomCssStored | null, ...lockedReads: (TCustomCssStored | null)[]) => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      defaultBrandKit: { customCss: value },
    } as never);
    const reads = lockedReads.length > 0 ? lockedReads : [value];
    tx.$queryRaw.mockReset();
    for (const read of reads) tx.$queryRaw.mockResolvedValueOnce([{ brandKitId: "kit_1", customCss: read }]);
    tx.$queryRaw.mockResolvedValue([{ brandKitId: "kit_1", customCss: reads[reads.length - 1] }]);
  };

  beforeEach(() => {
    vi.mocked(prisma.$transaction).mockImplementation(((fn: (client: typeof tx) => unknown) =>
      Promise.resolve(fn(tx))) as never);
  });

  test("an edit moves the replaced value into customCssPrevious atomically and invalidates every workspace its kit reaches", async () => {
    const existing = stored("old{}", null, 7);
    givenStored(existing);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(outcome).toMatchObject({ ok: true, changed: true });
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: "ws_1", organizationId: "org_1" },
      select: { defaultBrandKit: { select: { customCss: true } } },
    });
    expect(tx.brandKit.update).toHaveBeenCalledWith({
      where: { id: "kit_1" },
      data: {
        customCss: {
          light: { source: "new{}", compiled: "COMPILED(new{})" },
          dark: null,
          processorVersion: 7,
        },
        customCssPrevious: existing,
      },
      select: { id: true },
    });
    // ENG-7670: the Workspace default kit may be shared, so every workspace using it is refreshed.
    expect(invalidateBrandKitCaches).toHaveBeenCalledWith("kit_1");
  });

  test("processes the CSS before taking the row lock", async () => {
    givenStored(stored("old{}", null));
    const order: string[] = [];
    vi.mocked(processCustomCss).mockImplementation(({ input }: { input: TCustomCssInput }) => {
      order.push("process");
      return processedOk(input);
    });
    vi.mocked(prisma.$transaction).mockImplementation(((fn: (client: typeof tx) => unknown) => {
      order.push("lock");
      return Promise.resolve(fn(tx));
    }) as never);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(order).toEqual(["process", "lock"]);
  });

  test("a concurrent change is re-resolved against the newer value, and that value becomes previous", async () => {
    const concurrent = stored("theirs{}", null);
    givenStored(stored("old{}", null), concurrent, concurrent);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    // `replaced` is what the audit entry records as the old value: the locked read, not the first one.
    expect(outcome).toMatchObject({ ok: true, changed: true, replaced: concurrent });
    expect(processCustomCss).toHaveBeenCalledTimes(2);
    expect(tx.brandKit.update).toHaveBeenCalledTimes(1);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(concurrent);
  });

  test("a removal that a concurrent clear turned into an addition needs the plan again", async () => {
    givenStored(stored("a{}", "d{}"), null, null);
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "a{}", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "plan_required" });
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("a change in compiled version alone also counts as a concurrent change", async () => {
    givenStored(stored("old{}", null, 6), stored("old{}", null, 7), stored("old{}", null, 7));

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(stored("old{}", null, 7));
  });

  test("after one retry, a third contender is settled under the lock", async () => {
    const latest = stored("latest{}", null);
    givenStored(stored("old{}", null), stored("second{}", null), latest, latest);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(outcome).toMatchObject({ ok: true, changed: true, replaced: latest });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    expect(processCustomCss).toHaveBeenCalledTimes(3);
    expect(tx.brandKit.update).toHaveBeenCalledTimes(1);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(latest);
  });

  test("an edit is charged to the principal once, even when a concurrent change makes it re-resolve", async () => {
    givenStored(stored("old{}", null), stored("second{}", null), stored("latest{}", null));

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
      principal: "user_1",
    });

    expect(processCustomCss).toHaveBeenCalledTimes(3);
    expect(applyRateLimit).toHaveBeenCalledTimes(1);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");
  });

  test.each([
    ["re-saving the same CSS", { light: "old{}", dark: "" }],
    ["clearing it", null],
  ])("%s is not charged, so it still works on a spent budget", async (_label, input) => {
    givenStored(stored("old{}", null));
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Slow down", 30));

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input,
      principal: "user_1",
    });

    expect(outcome.ok).toBe(true);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("an edit on a spent budget throws before anything is processed or written", async () => {
    givenStored(stored("old{}", null));
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    await expect(
      updateWorkspaceCustomCss({
        workspaceId: "ws_1",
        organizationId: "org_1",
        input: { light: "new{}", dark: null },
        principal: "user_1",
      })
    ).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(processCustomCss).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
  });

  test("the first save keeps an older recoverable revision rather than overwriting it with nothing", async () => {
    givenStored(null);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(tx.brandKit.update.mock.calls[0][0].data).not.toHaveProperty("customCssPrevious");
  });

  test("clearing stores null and keeps what was cleared recoverable", async () => {
    const existing = stored("old{}", "dark{}");
    givenStored(existing);
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: null,
    });

    expect(outcome).toEqual({ ok: true, stored: null, warnings: [], changed: true, replaced: existing });
    const data = tx.brandKit.update.mock.calls[0][0].data;
    expect(data.customCssPrevious).toEqual(existing);
    expect(String(data.customCss)).toContain("DbNull");
  });

  test("restoring the previous revision is a normal save of its source", async () => {
    const current = stored("current{}", null);
    givenStored(current);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "restored{}", dark: null },
    });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_1");
    expect(processCustomCss).toHaveBeenCalledWith({
      scope: "workspace",
      input: { light: "restored{}", dark: null },
    });
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(current);
  });

  test("malformed CSS writes nothing and takes no lock, so the saved revision stays live", async () => {
    givenStored(stored("good{}", null));
    vi.mocked(processCustomCss).mockReturnValue({ ok: false, errors: [syntaxError] });

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "bad{", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "invalid_css", errors: [syntaxError] });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("an unchanged save writes nothing and invalidates nothing", async () => {
    givenStored(stored("same{}", null));

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "same{}", dark: "" },
    });

    expect(outcome).toMatchObject({ ok: true, changed: false });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("an unknown workspace, or one in another organization, is a ResourceNotFoundError", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(
      updateWorkspaceCustomCss({ workspaceId: "ws_x", organizationId: "org_1", input: null })
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("a workspace that disappears before the lock is a ResourceNotFoundError", async () => {
    givenStored(stored("old{}", null));
    tx.$queryRaw.mockReset();
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      updateWorkspaceCustomCss({ workspaceId: "ws_1", organizationId: "org_1", input: null })
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(tx.brandKit.update).not.toHaveBeenCalled();
  });
});

describe("isSameStoredCustomCss", () => {
  test("compares normalized source and processor version, never compiled output", () => {
    const a = stored("a{}", null, 7);
    expect(isSameStoredCustomCss(a, { ...a, light: { source: "a{}", compiled: "other" } })).toBe(true);
    expect(isSameStoredCustomCss(a, stored("a{}", " ", 7))).toBe(true);
    expect(isSameStoredCustomCss(a, stored("a{}", null, 8))).toBe(false);
    expect(isSameStoredCustomCss(a, stored("b{}", null, 7))).toBe(false);
    expect(isSameStoredCustomCss(null, null)).toBe(true);
    expect(isSameStoredCustomCss(a, null)).toBe(false);
  });
});

describe("getWorkspaceCustomCssRecord", () => {
  test("returns current and previous, treating a corrupt stored value as absent", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      defaultBrandKit: {
        customCss: stored("a{}", null),
        customCssPrevious: { light: "not the stored shape" },
      },
    } as never);

    await expect(getWorkspaceCustomCssRecord("ws_1")).resolves.toEqual({
      customCss: stored("a{}", null),
      previous: null,
    });
  });

  test("throws for an unknown workspace", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);
    await expect(getWorkspaceCustomCssRecord("ws_x")).rejects.toBeInstanceOf(ResourceNotFoundError);
  });
});

describe("resolveCopiedSurveyCustomCss", () => {
  test("a survey without CSS copies without CSS", async () => {
    await expect(
      resolveCopiedSurveyCustomCss({ source: null, destinationOrganizationId: "org_1" })
    ).resolves.toEqual({ customCss: null });
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("reprocesses the source for the destination rather than copying compiled output", async () => {
    const result = await resolveCopiedSurveyCustomCss({
      source: stored("a{}", null, 1),
      destinationOrganizationId: "org_dest",
    });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_dest");
    expect(result).toEqual({
      customCss: { light: { source: "a{}", compiled: "COMPILED(a{})" }, dark: null, processorVersion: 7 },
    });
  });

  test("charges the copier's budget, and a spent budget refuses the copy rather than dropping its CSS", async () => {
    const copy = () =>
      resolveCopiedSurveyCustomCss({
        source: stored("a{}", null),
        destinationOrganizationId: "org_dest",
        principal: "user_1",
      });

    await copy();
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));
    await expect(copy()).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  test("a destination without the plan gets no CSS and a notice", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    await expect(
      resolveCopiedSurveyCustomCss({ source: stored("a{}", null), destinationOrganizationId: "org_dest" })
    ).resolves.toEqual({ customCss: null, notice: "plan_required" });
  });

  test("source that no longer passes the processor is dropped with a notice", async () => {
    vi.mocked(processCustomCss).mockReturnValue({ ok: false, errors: [syntaxError] });

    await expect(
      resolveCopiedSurveyCustomCss({ source: stored("a{", null), destinationOrganizationId: "org_dest" })
    ).resolves.toEqual({ customCss: null, notice: "invalid_css" });
  });
});

describe("invalidateCustomCssCaches", () => {
  test("drops the environment state and the Targeting list, which both carry the workspace CSS", async () => {
    await invalidateCustomCssCaches("ws-1");

    expect(cache.del).toHaveBeenCalledWith([
      createCacheKey.workspace.state("ws-1"),
      createCacheKey.workspace.targeting("ws-1"),
    ]);
  });
});
