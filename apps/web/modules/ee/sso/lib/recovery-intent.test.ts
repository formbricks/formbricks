import { LINK_TTL_MS, intentInput, mockCache, store } from "./__mocks__/recovery-intent-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorCode } from "@formbricks/cache";
import { MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS } from "@/lib/authzed/mcp-grant-timeouts";
import {
  type TSsoRecoveryClaim,
  claimSsoRecoveryIntent,
  consumeSsoRecoveryIntent,
  createSsoRecoveryIntent,
  readSsoRecoveryIntent,
} from "./recovery-intent";

describe("SSO recovery intent", () => {
  beforeEach(() => {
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
  });

  describe("create", () => {
    test("returns an opaque 43-character base64url state id", async () => {
      await expect(createSsoRecoveryIntent(intentInput)).resolves.toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    test("round-trips the intent", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);

      await expect(readSsoRecoveryIntent(stateId)).resolves.toEqual({
        ...intentInput,
        createdAt: expect.any(Number),
      });
    });

    test("mints a distinct state id and key per intent, so two recoveries cannot collide", async () => {
      const first = await createSsoRecoveryIntent(intentInput);
      const second = await createSsoRecoveryIntent({ ...intentInput, userId: "other-user" });

      expect(first).not.toBe(second);
      expect(store.size).toBe(2);
      await expect(readSsoRecoveryIntent(first)).resolves.toMatchObject({ userId: intentInput.userId });
      await expect(readSsoRecoveryIntent(second)).resolves.toMatchObject({ userId: "other-user" });
    });

    test("keys on the hash, never on the state id itself", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const [key] = [...store.keys()];

      expect(key).not.toContain(stateId);
      expect(key).toMatch(/^fb:sso_recovery:\{[0-9a-f]{64}\}:intent$/);
    });

    test("puts the intent and its claim in one Redis Cluster hash slot", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      await claimSsoRecoveryIntent(stateId);

      // The claim script names both keys in one EVAL; Redis Cluster hashes only the `{...}` part.
      const redis = await mockCache.getRedisClient();
      const [, { keys }] = vi.mocked(redis!.eval).mock.calls.at(-1) as [string, { keys: string[] }];
      const hashTags = keys.map((key) => /\{([^}]+)\}/.exec(key)?.[1]);
      expect(hashTags).toHaveLength(2);
      expect(new Set(hashTags).size).toBe(1);
      expect(hashTags[0]).toMatch(/^[0-9a-f]{64}$/);
    });

    test("stores nothing the URL used to carry in the clear", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);

      // The state id is the whole of what travels; it must not encode the identity it stands for.
      expect(stateId).not.toContain(intentInput.userId);
      expect(stateId).not.toContain(intentInput.email);
    });

    test("stores with the verification-link TTL, so the link cannot outlive the intent", async () => {
      await createSsoRecoveryIntent(intentInput);

      expect([...store.values()][0].ttlMs).toBe(LINK_TTL_MS);
    });

    test("throws when the write fails, rather than emailing a link that cannot work", async () => {
      mockCache.set.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

      await expect(createSsoRecoveryIntent(intentInput)).rejects.toThrow(
        "Unable to store the SSO recovery intent"
      );
    });
  });

  describe("read", () => {
    test("returns null for an id that was never issued", async () => {
      await expect(readSsoRecoveryIntent("a".repeat(43))).resolves.toBeNull();
    });

    test.each([
      ["absent", undefined],
      ["empty", ""],
      ["too short", "a".repeat(42)],
      ["too long", "a".repeat(44)],
      ["not base64url", `${"a".repeat(42)}+`],
    ])("rejects a %s state id without touching Redis", async (_label, stateId) => {
      await expect(readSsoRecoveryIntent(stateId)).resolves.toBeNull();
      expect(mockCache.get).not.toHaveBeenCalled();
    });

    test("returns null rather than throwing when the cache is unreachable", async () => {
      mockCache.get.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

      await expect(readSsoRecoveryIntent("a".repeat(43))).resolves.toBeNull();
    });

    /**
     * The check that replaces the JWT signature. A Redis value carries no integrity guarantee, so every
     * field is validated on the way out — `callbackUrl` becomes a redirect and `providerAccountId`
     * becomes the SSO identity linked to the account, and a cast would hand both straight through.
     */
    test.each([
      ["a missing userId", { ...intentInput, userId: undefined }],
      ["a missing email", { ...intentInput, email: undefined }],
      ["a missing provider", { ...intentInput, provider: undefined }],
      ["a missing providerAccountId", { ...intentInput, providerAccountId: undefined }],
      ["a missing callbackUrl", { ...intentInput, callbackUrl: undefined }],
      ["a non-string callbackUrl", { ...intentInput, callbackUrl: { href: "https://evil.example" } }],
      ["a non-string providerAccountId", { ...intentInput, providerAccountId: 42 }],
      ["an empty userId", { ...intentInput, userId: "" }],
      ["a missing createdAt", { ...intentInput }],
      ["a non-numeric createdAt", { ...intentInput, createdAt: "yesterday" }],
    ])("discards a stored record with %s", async (_label, stored) => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const [key] = [...store.keys()];
      store.set(key, { value: stored });

      await expect(readSsoRecoveryIntent(stateId)).resolves.toBeNull();
    });
  });

  describe("claim", () => {
    const claimed = (claim: TSsoRecoveryClaim) => {
      expect(claim.kind).toBe("claimed");
      return claim as Extract<TSsoRecoveryClaim, { kind: "claimed" }>;
    };

    test("one request at a time may act on a live recovery", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);

      const first = claimed(await claimSsoRecoveryIntent(stateId));
      await expect(claimSsoRecoveryIntent(stateId)).resolves.toEqual({ kind: "held" });

      await first.release();
      await expect(claimSsoRecoveryIntent(stateId)).resolves.toMatchObject({ kind: "claimed" });
    });

    test("a spent recovery cannot be claimed, and says so rather than blaming another request", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      await consumeSsoRecoveryIntent(stateId);

      await expect(claimSsoRecoveryIntent(stateId)).resolves.toEqual({ kind: "spent" });
    });

    test("a claim that lapsed and was retaken is not freed by its first owner", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const first = claimed(await claimSsoRecoveryIntent(stateId));
      // The first claim's TTL ran out and another request claimed.
      for (const key of [...store.keys()]) if (key.endsWith(":claim")) store.delete(key);
      claimed(await claimSsoRecoveryIntent(stateId));

      await first.release();

      await expect(claimSsoRecoveryIntent(stateId)).resolves.toEqual({ kind: "held" });
    });

    test("gives back a claim that lands after the cache stopped waiting for it", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const redis = await mockCache.getRedisClient();
      const realEval = vi.mocked(redis!.eval).getMockImplementation()!;
      let land!: () => void;
      // Redis takes the claim, but only after the cache's deadline has given up on it.
      vi.mocked(redis!.eval).mockImplementationOnce(
        (...args) =>
          new Promise((resolve) => {
            land = () => resolve(realEval(...args));
          })
      );
      mockCache.runRedisOperation.mockImplementationOnce((operation) => {
        void operation(redis!);
        return Promise.reject(new Error("Redis operation timed out"));
      });

      await expect(claimSsoRecoveryIntent(stateId)).resolves.toEqual({ kind: "unavailable" });
      land();

      // The late claim is given back, so the recovery is claimable again rather than blocked for its TTL.
      await vi.waitFor(async () => {
        await expect(claimSsoRecoveryIntent(stateId)).resolves.toMatchObject({ kind: "claimed" });
      });
    });

    test("does not act when Redis cannot answer, and never throws", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      mockCache.runRedisOperation.mockRejectedValue(new Error("Redis unavailable"));

      await expect(claimSsoRecoveryIntent(stateId)).resolves.toEqual({ kind: "unavailable" });
    });

    test("expires on its own if never released", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      await claimSsoRecoveryIntent(stateId);

      const claim = [...store.entries()].find(([key]) => key.endsWith(":claim"));
      // Outlives the linking transaction's ceiling with room to spare, so it cannot lapse under a link.
      expect(claim?.[1].ttlMs).toBeGreaterThan(2 * MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS);
      expect(claim?.[1].ttlMs).toBeLessThanOrEqual(5 * 60 * 1000);
    });
  });
});
