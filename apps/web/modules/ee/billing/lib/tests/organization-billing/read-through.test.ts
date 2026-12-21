import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  getOrganizationBillingWithReadThroughSync,
  syncOrganizationBillingFromStripeExclusively,
} from "../../organization-billing";

describe("organization-billing", () => {
  test("getOrganizationBillingWithReadThroughSync returns cached billing when no stripe customer exists", async () => {
    const cachedBilling = {
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date().toISOString(),
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.prismaOrganizationBillingFindUnique).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync returns fresh cached billing without sync", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date().toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.prismaOrganizationBillingFindUnique).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync falls back to cached billing when sync fails", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    // The refresh runs in the background, so its failure is logged after the request returned.
    await vi.waitFor(() =>
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "Error", organizationId: "org_1" }),
        "Failed to refresh billing snapshot from Stripe"
      )
    );
    expect(mocks.loggerWarn).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
      expect.any(String)
    );
  });

  test("getOrganizationBillingWithReadThroughSync serves cached and skips sync when another process holds the lock", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // Lock NOT acquired (another request/process is already syncing this org).
    mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    // Single-flight: no Stripe sync + no OrganizationBilling write happen in the loser.
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
    // Lock is scoped to this org so it can't gate a different tenant's sync; each holder writes its own token.
    expect(mocks.cacheTryLock).toHaveBeenCalledWith(
      "org:org_1:billing-sync-lock",
      expect.any(String),
      30_000
    );
    expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync gives the lock back once its sync settles", async () => {
    mocks.cacheWithCacheNullable.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

    await getOrganizationBillingWithReadThroughSync("org_1");
    await vi.waitFor(() => expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1));
  });

  test("getOrganizationBillingWithReadThroughSync serves cached and skips sync when the lock backend is unavailable", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // Redis unavailable → tryLock returns an error Result; treat as "not acquired", serve cached.
    mocks.cacheTryLock.mockResolvedValue({ ok: false, error: { code: "RedisConnectionError" } });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync serves a stale snapshot without waiting for its refresh (ENG-2040)", async () => {
    vi.useFakeTimers();
    try {
      const cachedBilling = {
        stripeCustomerId: "cus_1",
        stripe: { lastSyncedAt: new Date("2020-01-01T00:00:00.000Z").toISOString() },
      };
      mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
      // The refresh hangs on its first DB read, so only a caller that doesn't wait for it can return.
      mocks.prismaOrganizationBillingFindUnique.mockReturnValue(new Promise(() => {}));

      let result: unknown = "pending";
      void getOrganizationBillingWithReadThroughSync("org_1").then((value) => {
        result = value;
      });
      // Flush promise jobs only: no timer may fire, so a deadline-bound wait can't be what returns.
      await vi.advanceTimersByTimeAsync(0);

      expect(result).toEqual(cachedBilling);
      // The refresh still started in the background, and holds the lock until it settles.
      expect(mocks.prismaOrganizationBillingFindUnique).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("getOrganizationBillingWithReadThroughSync serves the cached snapshot even when its refresh succeeds", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { plan: "pro", lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // The refresh finds the row and a customer with no subscription, so it syncs the org to hobby.
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro", lastSyncedEventId: null },
    });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    // The request gets the snapshot it read, not the synced one.
    expect(result).toBe(cachedBilling);
    // The refresh writes the synced plan and clears the cache, so the next read gets it.
    await vi.waitFor(() => expect(mocks.cacheDel).toHaveBeenCalledWith(["billing-cache-key"]));
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({ stripe: expect.objectContaining({ plan: "free", catalog: "Q4_26" }) }),
    });
    await vi.waitFor(() => expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1));
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync bypasses Redis cache in self-hosted mode", async () => {
    mocks.isCloud = false;
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: null,
    });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(mocks.cacheWithCacheNullable).not.toHaveBeenCalled();
    expect(result).toEqual({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: expect.any(Date),
    });
  });

  test("getOrganizationBillingWithReadThroughSync returns null when organization billing is missing", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(null);
    mocks.cacheWithCacheNullable.mockImplementation(async (fn: () => Promise<unknown>) => await fn());

    await expect(getOrganizationBillingWithReadThroughSync("org_1")).resolves.toBeNull();
  });

  describe("syncOrganizationBillingFromStripeExclusively", () => {
    const storedBilling = {
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro", lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };

    beforeEach(() => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(storedBilling);
    });

    test("syncs holding the organization's billing lock, and gives it back", async () => {
      await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(mocks.cacheTryLock).toHaveBeenCalledWith(
        "org:org_1:billing-sync-lock",
        expect.any(String),
        30_000
      );
      expect(mocks.subscriptionsList).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
    });

    test("gives the lock back when the sync fails", async () => {
      mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

      await expect(syncOrganizationBillingFromStripeExclusively("org_1")).rejects.toThrow("stripe down");
      expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
    });

    test("answers the stored snapshot without syncing while another holder has the lock", async () => {
      mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

      const result = await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(result?.stripe?.plan).toBe("pro");
      expect(mocks.subscriptionsList).not.toHaveBeenCalled();
      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    });

    test("syncs without the lock when Redis is unavailable", async () => {
      mocks.cacheTryLock.mockResolvedValue({ ok: false, error: { code: "RedisConnectionError" } });

      await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(mocks.subscriptionsList).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    });

    test("does nothing off Formbricks Cloud", async () => {
      mocks.isCloud = false;

      expect(await syncOrganizationBillingFromStripeExclusively("org_1")).toBeNull();
      expect(mocks.cacheTryLock).not.toHaveBeenCalled();
    });

    describe("for the Stripe webhook (wait, then sync anyway)", () => {
      const webhookOptions = {
        event: { id: "evt_1", created: 1739923200 },
        waitMs: 5_000,
        whenBusy: "syncUnlocked" as const,
      };

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date", "performance"] });
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      test("waits for the lock, then syncs holding it and gives it back", async () => {
        mocks.cacheTryLock
          .mockResolvedValueOnce({ ok: true, data: false })
          .mockResolvedValueOnce({ ok: true, data: true });

        const sync = syncOrganizationBillingFromStripeExclusively("org_1", webhookOptions);
        await vi.advanceTimersByTimeAsync(250);
        await sync;

        expect(mocks.cacheTryLock).toHaveBeenCalledTimes(2);
        expect(mocks.subscriptionsList).toHaveBeenCalled();
        expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
        expect(mocks.loggerWarn).not.toHaveBeenCalledWith(
          expect.anything(),
          "Organization billing lock still busy; syncing from Stripe without it"
        );
      });

      test("syncs without the lock and logs at warn when it stays busy past the wait", async () => {
        mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

        const sync = syncOrganizationBillingFromStripeExclusively("org_1", webhookOptions);
        await vi.advanceTimersByTimeAsync(5_000);
        await sync;

        expect(mocks.subscriptionsList).toHaveBeenCalled();
        expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalled();
        expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
          { organizationId: "org_1", eventId: "evt_1", waitMs: 5_000 },
          "Organization billing lock still busy; syncing from Stripe without it"
        );
      });
    });
  });
});
