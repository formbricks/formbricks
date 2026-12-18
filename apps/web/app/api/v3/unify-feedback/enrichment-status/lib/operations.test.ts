import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requireUnifyFeedbackWorkspaceAccess } from "@/app/api/v3/lib/feedback-access";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { cache } from "@/lib/cache";
import { getFeedbackDirectoriesByWorkspaceId } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import {
  ENRICHMENT_POLL_INTERVAL_MS,
  type TEnrichmentStatusResponse,
} from "@/modules/ee/unify-feedback/enrichment-status/lib/enrichment";
import { getEnrichmentStatus } from "@/modules/hub/service";
import type { EnrichmentStatusResponse } from "@/modules/hub/types";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { ENRICHMENT_STATUS_CACHE_TTL_MS, getV3EnrichmentStatus } from "./operations";

vi.mock("server-only", () => ({}));

// An in-memory stand-in for Redis that honours the TTL against the (fake) clock.
const { cacheStore, cacheDown } = vi.hoisted(() => ({
  cacheStore: new Map<string, { value: unknown; expiresAt: number }>(),
  cacheDown: { value: false },
}));

vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn((key: string) => {
      if (cacheDown.value) return Promise.resolve({ ok: false, error: { code: "redis_connection_error" } });
      const entry = cacheStore.get(key);
      if (!entry || entry.expiresAt <= Date.now()) return Promise.resolve({ ok: true, data: null });
      return Promise.resolve({ ok: true, data: entry.value });
    }),
    set: vi.fn((key: string, value: unknown, ttlMs: number) => {
      cacheStore.set(key, { value, expiresAt: Date.now() + ttlMs });
      return Promise.resolve({ ok: true, data: undefined });
    }),
  },
}));

vi.mock("@/app/api/v3/lib/feedback-access", () => ({
  requireUnifyFeedbackWorkspaceAccess: vi.fn(),
}));

vi.mock("@/modules/ee/feedback-directory/lib/feedback-directory", () => ({
  getFeedbackDirectoriesByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/hub/service", () => ({
  getEnrichmentStatus: vi.fn(),
}));

const workspaceId = "clxx1234567890123456789012";
const context: V3WorkspaceContext = { workspaceId, organizationId: "org_1" };
const base = { authentication: null, workspaceId, requestId: "req_1", instance: "/x" };

const hubStatus = (tenantId: string, done: number): EnrichmentStatusResponse => ({
  tenant_id: tenantId,
  translation: { enabled: true, eligible: 100, done },
  sentiment: { enabled: false, eligible: 0, done: 0 },
  emotions: { enabled: false, eligible: 0, done: 0 },
});

const readBody = async (response: Response): Promise<TEnrichmentStatusResponse> =>
  ((await response.json()) as { data: TEnrichmentStatusResponse }).data;

describe("getV3EnrichmentStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheStore.clear();
    cacheDown.value = false;
    vi.mocked(requireUnifyFeedbackWorkspaceAccess).mockResolvedValue(context);
  });

  test("short-circuits on the authorization response without reaching the Hub", async () => {
    const forbidden = new Response(null, { status: 403 });
    vi.mocked(requireUnifyFeedbackWorkspaceAccess).mockResolvedValue(forbidden);

    const response = await getV3EnrichmentStatus(base);

    expect(response).toBe(forbidden);
    expect(getFeedbackDirectoriesByWorkspaceId).not.toHaveBeenCalled();
    expect(getEnrichmentStatus).not.toHaveBeenCalled();
  });

  test("resolves the tenant ids from the workspace's own directories", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: "frd-1" },
      { id: "frd-2" },
    ] as Awaited<ReturnType<typeof getFeedbackDirectoriesByWorkspaceId>>);
    vi.mocked(getEnrichmentStatus).mockImplementation((tenantId: string) =>
      Promise.resolve({
        data: hubStatus(tenantId, 40),
        error: null,
      })
    );

    const response = await getV3EnrichmentStatus(base);

    expect(getFeedbackDirectoriesByWorkspaceId).toHaveBeenCalledWith(workspaceId);
    expect(getEnrichmentStatus).toHaveBeenCalledWith("frd-1");
    expect(getEnrichmentStatus).toHaveBeenCalledWith("frd-2");
    await expect(readBody(response)).resolves.toEqual({
      enrichments: [{ kind: "translation", eligible: 200, done: 80, failedTerminal: 0, pending: 120 }],
      unavailable: false,
    });
  });

  test("reports no enrichments when the workspace has no directory", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([]);

    const response = await getV3EnrichmentStatus(base);

    expect(getEnrichmentStatus).not.toHaveBeenCalled();
    await expect(readBody(response)).resolves.toEqual({ enrichments: [], unavailable: false });
  });

  test("degrades to unavailable rather than erroring when every directory fails", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([{ id: "frd-1" }] as Awaited<
      ReturnType<typeof getFeedbackDirectoriesByWorkspaceId>
    >);
    vi.mocked(getEnrichmentStatus).mockResolvedValue({ data: null, error: { ...NO_CONFIG_ERROR } });

    const response = await getV3EnrichmentStatus(base);

    expect(response.status).toBe(200);
    await expect(readBody(response)).resolves.toEqual({ enrichments: [], unavailable: true });
  });

  test("keeps the directories that answered when one of them fails", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: "frd-1" },
      { id: "frd-2" },
    ] as Awaited<ReturnType<typeof getFeedbackDirectoriesByWorkspaceId>>);
    vi.mocked(getEnrichmentStatus).mockImplementation((tenantId: string) =>
      Promise.resolve(
        tenantId === "frd-1"
          ? { data: hubStatus(tenantId, 25), error: null }
          : { data: null, error: { ...NO_CONFIG_ERROR } }
      )
    );

    const response = await getV3EnrichmentStatus(base);

    // The failed directory is left out entirely — counting it as zero-done would invent a backlog.
    await expect(readBody(response)).resolves.toEqual({
      enrichments: [{ kind: "translation", eligible: 100, done: 25, failedTerminal: 0, pending: 75 }],
      unavailable: false,
    });
  });

  describe("per-workspace cache", () => {
    const oneDirectory = () => {
      vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([{ id: "frd-1" }] as Awaited<
        ReturnType<typeof getFeedbackDirectoriesByWorkspaceId>
      >);
    };
    const expected = {
      enrichments: [{ kind: "translation", eligible: 100, done: 40, failedTerminal: 0, pending: 60 }],
      unavailable: false,
    };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-12T10:00:00.000Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test("keeps the TTL within the client's poll interval", () => {
      expect(ENRICHMENT_STATUS_CACHE_TTL_MS).toBeGreaterThan(0);
      expect(ENRICHMENT_STATUS_CACHE_TTL_MS).toBeLessThanOrEqual(ENRICHMENT_POLL_INTERVAL_MS);
    });

    test("answers a second call within the TTL without reaching the Hub, and recounts after it", async () => {
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockImplementation((tenantId: string) =>
        Promise.resolve({
          data: hubStatus(tenantId, 40),
          error: null,
        })
      );

      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      vi.advanceTimersByTime(ENRICHMENT_STATUS_CACHE_TTL_MS - 1);
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
    });

    test("still runs the access check on a cached answer", async () => {
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockResolvedValue({ data: hubStatus("frd-1", 40), error: null });
      await getV3EnrichmentStatus(base);

      const forbidden = new Response(null, { status: 403 });
      vi.mocked(requireUnifyFeedbackWorkspaceAccess).mockResolvedValue(forbidden);

      await expect(getV3EnrichmentStatus(base)).resolves.toBe(forbidden);
      expect(requireUnifyFeedbackWorkspaceAccess).toHaveBeenCalledTimes(2);
    });

    test("keeps one workspace's count apart from another's", async () => {
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockResolvedValue({ data: hubStatus("frd-1", 40), error: null });
      await getV3EnrichmentStatus(base);

      const otherWorkspaceId = "clyy1234567890123456789012";
      vi.mocked(requireUnifyFeedbackWorkspaceAccess).mockResolvedValue({
        workspaceId: otherWorkspaceId,
        organizationId: "org_2",
      });
      await getV3EnrichmentStatus({ ...base, workspaceId: otherWorkspaceId });

      expect(getFeedbackDirectoriesByWorkspaceId).toHaveBeenLastCalledWith(otherWorkspaceId);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
    });

    test("does not cache an unavailable answer", async () => {
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockResolvedValueOnce({ data: null, error: { ...NO_CONFIG_ERROR } });
      vi.mocked(getEnrichmentStatus).mockResolvedValueOnce({ data: hubStatus("frd-1", 40), error: null });

      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual({
        enrichments: [],
        unavailable: true,
      });
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
    });

    test("does not cache an answer with nothing pending, which stops the client's polling", async () => {
      // A cached zero would answer the refetch the CSV import triggers, and the client would stay dark on
      // the new backlog: polling stops at zero and nothing asks again once the entry expires.
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockResolvedValueOnce({ data: hubStatus("frd-1", 100), error: null });
      vi.mocked(getEnrichmentStatus).mockResolvedValueOnce({ data: hubStatus("frd-1", 40), error: null });

      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual({
        enrichments: [{ kind: "translation", eligible: 100, done: 100, failedTerminal: 0, pending: 0 }],
        unavailable: false,
      });
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
    });

    test("caches a partial answer when only some directories fail", async () => {
      vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
        { id: "frd-1" },
        { id: "frd-2" },
      ] as Awaited<ReturnType<typeof getFeedbackDirectoriesByWorkspaceId>>);
      vi.mocked(getEnrichmentStatus).mockImplementation((tenantId: string) =>
        Promise.resolve(
          tenantId === "frd-1"
            ? { data: hubStatus(tenantId, 40), error: null }
            : { data: null, error: { ...NO_CONFIG_ERROR } }
        )
      );

      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
    });

    test("counts on every call when the cache is down", async () => {
      cacheDown.value = true;
      oneDirectory();
      vi.mocked(getEnrichmentStatus).mockResolvedValue({ data: hubStatus("frd-1", 40), error: null });

      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      await expect(readBody(await getV3EnrichmentStatus(base))).resolves.toEqual(expected);
      expect(getEnrichmentStatus).toHaveBeenCalledTimes(2);
      expect(cache.set).not.toHaveBeenCalled();
    });
  });
});
