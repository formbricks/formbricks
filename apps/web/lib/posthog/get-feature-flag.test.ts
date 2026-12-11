import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFeatureFlag: vi.fn(),
  loggerWarn: vi.fn(),
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
}));

const FIVE_MINUTES_MS = 5 * 60 * 1000;

const loadWithPostHog = async () => {
  vi.doMock("server-only", () => ({}));
  vi.doMock("@formbricks/logger", () => ({
    logger: { warn: mocks.loggerWarn },
  }));
  vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
  vi.doMock("./server", () => ({
    posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
  }));
  vi.doMock("@/lib/cache", () => ({
    cache: { get: mocks.cacheGet, set: mocks.cacheSet },
  }));

  const { createCacheKey } = await import("@formbricks/cache");
  const { getPostHogFeatureFlag } = await import("./get-feature-flag");
  return { createCacheKey, getPostHogFeatureFlag };
};

describe("getPostHogFeatureFlag", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  test("returns false when PostHog is not configured", async () => {
    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: undefined }));
    vi.doMock("./server", () => ({
      posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(getPostHogFeatureFlag("user123", "test-flag")).resolves.toBe(false);
    expect(mocks.getFeatureFlag).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
  });

  test("returns false when posthogServerClient is null", async () => {
    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
    vi.doMock("./server", () => ({
      posthogServerClient: null,
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(getPostHogFeatureFlag("user123", "test-flag")).resolves.toBe(false);
    expect(mocks.getFeatureFlag).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
  });

  test("forwards distinctId, flagKey, and mapped groups to PostHog", async () => {
    mocks.getFeatureFlag.mockResolvedValue(true);

    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
    vi.doMock("./server", () => ({
      posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(
      getPostHogFeatureFlag("user123", "experiment-flag", {
        organizationId: "org_123",
        workspaceId: "ws_456",
      })
    ).resolves.toBe(true);

    expect(mocks.getFeatureFlag).toHaveBeenCalledWith("experiment-flag", "user123", {
      groups: {
        organization: "org_123",
        workspace: "ws_456",
      },
    });
  });

  test("preserves variant string responses", async () => {
    mocks.getFeatureFlag.mockResolvedValue("variant-a");

    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
    vi.doMock("./server", () => ({
      posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(getPostHogFeatureFlag("user123", "experiment-flag")).resolves.toBe("variant-a");
  });

  test("coerces undefined to false", async () => {
    mocks.getFeatureFlag.mockResolvedValue(undefined);

    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
    vi.doMock("./server", () => ({
      posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(getPostHogFeatureFlag("user123", "experiment-flag")).resolves.toBe(false);
  });

  test("logs and returns false when PostHog throws", async () => {
    mocks.getFeatureFlag.mockRejectedValue(new Error("network error"));

    vi.doMock("server-only", () => ({}));
    vi.doMock("@formbricks/logger", () => ({
      logger: { warn: mocks.loggerWarn },
    }));
    vi.doMock("@/lib/constants", () => ({ POSTHOG_KEY: "phc_test_key" }));
    vi.doMock("./server", () => ({
      posthogServerClient: { getFeatureFlag: mocks.getFeatureFlag },
    }));

    const { getPostHogFeatureFlag } = await import("./get-feature-flag");

    await expect(getPostHogFeatureFlag("user123", "experiment-flag")).resolves.toBe(false);
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      { error: expect.objectContaining({ errName: "Error" }), flagKey: "experiment-flag" },
      "Failed to evaluate PostHog feature flag"
    );
  });

  describe("with the cache option", () => {
    beforeEach(() => {
      mocks.cacheSet.mockResolvedValue({ ok: true, data: undefined });
    });

    test("answers from the cache without calling PostHog on a hit", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: "variant-a" });
      const { createCacheKey, getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe("variant-a");

      expect(mocks.cacheGet).toHaveBeenCalledWith(
        createCacheKey.posthog.featureFlag("experiment-flag", "user123", undefined)
      );
      expect(mocks.getFeatureFlag).not.toHaveBeenCalled();
      expect(mocks.cacheSet).not.toHaveBeenCalled();
    });

    test("counts a cached false from a real evaluation as a hit", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: false });
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(false);
      expect(mocks.getFeatureFlag).not.toHaveBeenCalled();
    });

    test("calls PostHog once on a miss and stores the variant for five minutes", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.getFeatureFlag.mockResolvedValue("variant-b");
      const { createCacheKey, getPostHogFeatureFlag } = await loadWithPostHog();
      const context = { organizationId: "org_123", workspaceId: "ws_456" };

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", context, { cache: true })
      ).resolves.toBe("variant-b");

      const key = createCacheKey.posthog.featureFlag("experiment-flag", "user123", context);
      expect(mocks.cacheGet).toHaveBeenCalledWith(key);
      expect(mocks.getFeatureFlag).toHaveBeenCalledTimes(1);
      expect(mocks.cacheSet).toHaveBeenCalledWith(key, "variant-b", FIVE_MINUTES_MS);
    });

    test("stores a false that PostHog evaluated", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.getFeatureFlag.mockResolvedValue(false);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(false);
      expect(mocks.cacheSet).toHaveBeenCalledWith(expect.any(String), false, FIVE_MINUTES_MS);
    });

    test("still calls PostHog when Redis reports an error", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
      mocks.getFeatureFlag.mockResolvedValue(true);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(true);
      expect(mocks.getFeatureFlag).toHaveBeenCalledTimes(1);
    });

    test("treats a cached value that is not a variant as a miss", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: 42 });
      mocks.getFeatureFlag.mockResolvedValue(true);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(true);
      expect(mocks.getFeatureFlag).toHaveBeenCalledTimes(1);
    });

    test("still calls PostHog when the cache read throws", async () => {
      mocks.cacheGet.mockRejectedValue(new Error("redis down"));
      mocks.getFeatureFlag.mockResolvedValue("variant-a");
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe("variant-a");
      expect(mocks.getFeatureFlag).toHaveBeenCalledTimes(1);
    });

    test("returns the variant when the cache write fails", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.cacheSet.mockRejectedValue(new Error("redis down"));
      mocks.getFeatureFlag.mockResolvedValue("variant-a");
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe("variant-a");
    });

    test("logs a cache write that Redis reports as failed and still returns the variant", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.cacheSet.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
      mocks.getFeatureFlag.mockResolvedValue("variant-a");
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe("variant-a");
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        { errorCode: "redis_connection_error", key: expect.any(String) },
        "Failed to cache PostHog feature flag"
      );
    });

    test("calls PostHog without the cache when no cache key can be built", async () => {
      mocks.getFeatureFlag.mockResolvedValue(true);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(getPostHogFeatureFlag("", "experiment-flag", undefined, { cache: true })).resolves.toBe(
        true
      );
      expect(mocks.cacheGet).not.toHaveBeenCalled();
      expect(mocks.getFeatureFlag).toHaveBeenCalledTimes(1);
    });

    test("returns false and stores nothing when PostHog throws", async () => {
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.getFeatureFlag.mockRejectedValue(new Error("network error"));
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(false);
      expect(mocks.cacheSet).not.toHaveBeenCalled();
    });

    test("returns false and stores nothing when PostHog gives no answer", async () => {
      // posthog-node resolves undefined, rather than throwing, when its /flags request fails.
      mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
      mocks.getFeatureFlag.mockResolvedValue(undefined);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(
        getPostHogFeatureFlag("user123", "experiment-flag", undefined, { cache: true })
      ).resolves.toBe(false);
      expect(mocks.cacheSet).not.toHaveBeenCalled();
    });

    test("leaves the cache alone for callers that don't opt in", async () => {
      mocks.getFeatureFlag.mockResolvedValue(true);
      const { getPostHogFeatureFlag } = await loadWithPostHog();

      await expect(getPostHogFeatureFlag("user123", "experiment-flag")).resolves.toBe(true);
      expect(mocks.cacheGet).not.toHaveBeenCalled();
      expect(mocks.cacheSet).not.toHaveBeenCalled();
    });
  });
});
