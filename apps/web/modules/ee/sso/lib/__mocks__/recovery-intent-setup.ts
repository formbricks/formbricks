import { vi } from "vitest";
import { cache } from "@/lib/cache";

/**
 * `vitestSetup.ts` stubs `crypto.createHash` to the constant `"fake-hash"` for the license checks. This
 * module derives its cache key from `sha256(stateId)`, so under that stub every state id collapses onto
 * one key: two intents would overwrite each other and a key-derivation regression would be invisible.
 * Restore the real implementation for these suites — the store depends on keys actually differing.
 */
vi.mock("crypto", async () => await vi.importActual<typeof import("crypto")>("crypto"));

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

vi.mock("@/lib/cache", () => ({
  cache: { get: vi.fn(), set: vi.fn(), del: vi.fn(), getRedisClient: vi.fn(), runRedisOperation: vi.fn() },
}));

export const mockCache = vi.mocked(cache);

/**
 * A real store rather than assertions on `cache.set` call arguments.
 *
 * Reading back through the same key derivation is what makes the round-trip tests bind anything: with
 * `expect(cache.set).toHaveBeenCalledWith(...)` the key could be the raw state id, or a constant, and
 * every test would still pass.
 */
export const store = new Map<string, { value: unknown; ttlMs?: number }>();

export const LINK_TTL_MS = 60 * 15 * 1000;

export const intentInput = {
  userId: "cm5q1x2y30000abcdefghijkl",
  email: "matti@formbricks.com",
  provider: "azuread",
  providerAccountId: "00000000-1111-2222-3333-444444444444",
  callbackUrl: "https://test-webapp-url.com/workspaces/abc/surveys",
};

export const resetRecoveryIntentMocks = () => {
  vi.resetAllMocks();
  store.clear();

  mockCache.set.mockImplementation((key: string, value: unknown, ttlMs?: number) => {
    store.set(key, { value, ttlMs });
    return Promise.resolve({ ok: true, data: undefined });
  });
  mockCache.get.mockImplementation((key: string) =>
    Promise.resolve({
      ok: true,
      // The real service JSON round-trips, so mirror that rather than handing back the same object.
      data: store.has(key) ? JSON.parse(JSON.stringify(store.get(key)!.value)) : null,
    })
  );
  mockCache.del.mockImplementation((keys: string[]) => {
    keys.forEach((key) => store.delete(key));
    return Promise.resolve({ ok: true, data: undefined });
  });
  // Real EXPIRE semantics, which is the whole point of using it: a no-op returning 0 on a key that is
  // no longer there. A stub that always "succeeded" would hide the resurrection this guards against.
  mockCache.getRedisClient.mockResolvedValue({
    expire: vi.fn((key: string, seconds: number) => {
      const entry = store.get(key);
      if (!entry) return Promise.resolve(0);
      store.set(key, { ...entry, ttlMs: seconds * 1000 });
      return Promise.resolve(1);
    }),
    // Real DEL semantics: the number of keys removed, 0 when it was already gone.
    del: vi.fn((key: string) => Promise.resolve(store.delete(key) ? 1 : 0)),
    // The two claim scripts, with the semantics their Lua gives them in Redis.
    eval: vi.fn((script: string, { keys, arguments: args }: { keys: string[]; arguments: string[] }) => {
      if (script.includes("EXISTS")) {
        const [intentKey, claimKey] = keys;
        if (!store.has(intentKey)) return Promise.resolve(0);
        if (store.has(claimKey)) return Promise.resolve(2);
        store.set(claimKey, { value: args[0], ttlMs: Number(args[1]) });
        return Promise.resolve(1);
      }
      const [claimKey] = keys;
      if (store.get(claimKey)?.value !== args[0]) return Promise.resolve(0);
      store.delete(claimKey);
      return Promise.resolve(1);
    }),
  } as never);
  mockCache.runRedisOperation.mockImplementation(async (operation) => {
    const redis = await mockCache.getRedisClient();
    if (!redis) throw new Error("Redis unavailable");
    return operation(redis);
  });
};
