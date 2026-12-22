import { LINK_TTL_MS, intentInput, mockCache, store } from "./__mocks__/recovery-intent-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type TSsoRecoveryIntent,
  consumeSsoRecoveryIntent,
  createSsoRecoveryIntent,
  getSsoRecoveryPairedTtlSeconds,
  readSsoRecoveryIntent,
  refreshSsoRecoveryIntent,
} from "./recovery-intent";

// One resend's worth of slack past the link TTL — see INTENT_MAX_LIFETIME_MS.
const MAX_LIFETIME_MS = LINK_TTL_MS * 2;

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

  describe("consume", () => {
    test("removes the record, so a completed recovery cannot be replayed", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);

      await consumeSsoRecoveryIntent(stateId);

      await expect(readSsoRecoveryIntent(stateId)).resolves.toBeNull();
    });

    test("says whether this call removed it, so a race has exactly one winner", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);

      await expect(consumeSsoRecoveryIntent(stateId)).resolves.toBe(true);
      await expect(consumeSsoRecoveryIntent(stateId)).resolves.toBe(false);
    });

    test("never throws when the delete fails — the account link has already committed", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      mockCache.runRedisOperation.mockRejectedValue(new Error("Redis unavailable"));

      await expect(consumeSsoRecoveryIntent(stateId)).resolves.toBe(false);
    });
  });

  /**
   * The number a resend gives to BOTH halves of the flow.
   *
   * The link and the intent are needed together, so whichever expires first ends recovery — and if the
   * link is the survivor the user is signed in and then told recovery failed. A resend is the one place
   * they can come apart, because the intent's refresh is capped against `createdAt` while a freshly
   * minted link would otherwise take a full TTL however close that ceiling is.
   */
  describe("paired ttl for a resend", () => {
    const LINK_TTL_SECONDS = LINK_TTL_MS / 1000;
    const intentAged = (ageMs: number): TSsoRecoveryIntent => ({
      ...intentInput,
      createdAt: Date.now() - ageMs,
    });

    test("gives a resend well inside the ceiling the full link TTL", () => {
      expect(getSsoRecoveryPairedTtlSeconds(intentAged(0))).toBe(LINK_TTL_SECONDS);
    });

    test("returns nothing to send once the absolute lifetime has passed", () => {
      expect(getSsoRecoveryPairedTtlSeconds(intentAged(MAX_LIFETIME_MS + 1))).toBe(0);
    });

    /**
     * The invariant, swept rather than sampled at one age: whatever the record's age, the lifetime
     * handed out can never reach past the ceiling. Asserted as an absolute instant — `createdAt + ttl`
     * against `createdAt + MAX` cancels `createdAt` and would pass for any TTL under the ceiling,
     * which is the shape that made an earlier assertion here unfalsifiable.
     */
    test.each([0, 1, 60, LINK_TTL_MS / 2, LINK_TTL_MS, LINK_TTL_MS + 1, MAX_LIFETIME_MS - 1000])(
      "aged %ims, expires no later than the ceiling and never beyond one link TTL",
      (ageMs) => {
        const intent = intentAged(ageMs);
        const now = Date.now();

        const ttlSeconds = getSsoRecoveryPairedTtlSeconds(intent);

        expect(now + ttlSeconds * 1000).toBeLessThanOrEqual(intent.createdAt + MAX_LIFETIME_MS);
        expect(ttlSeconds).toBeLessThanOrEqual(LINK_TTL_SECONDS);
      }
    );

    /**
     * Past one link TTL of age the clamp has to actually bite, or the sweep above is satisfied by a
     * function that always returns the full TTL.
     */
    test("clamps below a full link TTL once the ceiling is nearer than one", () => {
      expect(getSsoRecoveryPairedTtlSeconds(intentAged(LINK_TTL_MS + 60_000))).toBeLessThan(LINK_TTL_SECONDS);
    });
  });

  describe("refresh", () => {
    const storedIntent = (createdAt: number): TSsoRecoveryIntent => ({ ...intentInput, createdAt });
    // Refresh takes the TTL rather than the record, so drive it the way the resend action does: through
    // `getSsoRecoveryPairedTtlSeconds`. Composing them here keeps these assertions on the behaviour a
    // resend actually produces, instead of on a number no caller would pass.
    const pairedTtl = (createdAt: number): number => getSsoRecoveryPairedTtlSeconds(storedIntent(createdAt));

    test("re-pairs a resent link with a full TTL while well inside the absolute lifetime", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const [key] = [...store.keys()];
      // Age it first, as a link resent later in the window would find it. Asserted against a record still
      // carrying its issued TTL, this cannot fail: a refresh that does nothing at all leaves the same
      // value, which is what made an earlier version of this test green against a no-op.
      store.set(key, { ...store.get(key)!, ttlMs: 60 * 1000 });

      await refreshSsoRecoveryIntent(stateId, pairedTtl(Date.now()));

      expect(store.get(key)!.ttlMs).toBe(LINK_TTL_MS);
    });

    /**
     * A resend and a completion can race. Refresh must extend a live record, never write one back —
     * otherwise a resend landing just after completion resurrects the intent that completion consumed,
     * and single use quietly stops holding.
     */
    test("cannot resurrect an intent that a completion already consumed", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      await consumeSsoRecoveryIntent(stateId);

      await refreshSsoRecoveryIntent(stateId, pairedTtl(Date.now()));

      expect(store.size).toBe(0);
      await expect(readSsoRecoveryIntent(stateId)).resolves.toBeNull();
    });

    test("does nothing when Redis is unavailable, rather than throwing at the caller", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      mockCache.getRedisClient.mockResolvedValue(null);

      await expect(refreshSsoRecoveryIntent(stateId, pairedTtl(Date.now()))).resolves.toBeUndefined();
    });

    /**
     * `POST /api/internal/verification-emails` is unauthenticated, so a plain sliding window would let anyone
     * holding a state id keep an intent alive forever. `createdAt` never moves, so the slide is capped.
     */
    test("clamps the TTL so a refresh cannot push expiry past the absolute lifetime", async () => {
      const now = Date.now();
      const stateId = await createSsoRecoveryIntent(intentInput);
      // Deep enough in that only half a link TTL of absolute lifetime is left. The record keeps the full
      // TTL it was issued with, so a refresh that does nothing also fails the expiry assertion below.
      const createdAt = now - (MAX_LIFETIME_MS - LINK_TTL_MS / 2);

      await refreshSsoRecoveryIntent(stateId, pairedTtl(createdAt));

      const { ttlMs } = [...store.values()][0];
      // The resulting EXPIRY, measured from now — not the TTL in isolation. `createdAt + ttlMs` versus
      // `createdAt + MAX_LIFETIME_MS` cancels `createdAt` and only says `ttlMs <= MAX_LIFETIME_MS`,
      // which a full link TTL always satisfies. Elapsed time cannot flake this: any drift after `now`
      // shrinks the remaining lifetime, so `ttlMs` only ever comes out smaller.
      expect(now + ttlMs!).toBeLessThanOrEqual(createdAt + MAX_LIFETIME_MS);
      expect(ttlMs).toBeLessThan(LINK_TTL_MS);
    });

    test("leaves the expiry alone once the absolute lifetime has elapsed", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const [key] = [...store.keys()];
      // Age the stored TTL first. Asserted against a record still carrying its issued TTL, "unchanged"
      // is indistinguishable from "re-set to the same full TTL", and the assertion cannot fail —
      // dropping the absolute-lifetime guard left it green. A lowered TTL is a value only a real
      // refresh would overwrite.
      const agedTtlMs = 60 * 1000;
      store.set(key, { ...store.get(key)!, ttlMs: agedTtlMs });

      await refreshSsoRecoveryIntent(stateId, pairedTtl(Date.now() - MAX_LIFETIME_MS - 1));

      // The TTL, not the call order: an implementation that reaches Redis and then declines to extend
      // is equally correct, so asserting "never asked for a client" would fail a correct one.
      expect(store.get(key)!.ttlMs).toBe(agedTtlMs);
    });

    /**
     * A lifetime that is not a real number must never reach EXPIRE. `NaN` is the one that matters: it
     * fails every comparison, so a guard written as `ttlSeconds <= 0` lets it straight through — which
     * is what Sonar's S1940 suggestion would have reintroduced here.
     */
    test.each([
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["a negative TTL", -1],
    ])("ignores %s rather than passing it to EXPIRE", async (_label, ttlSeconds) => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const [key] = [...store.keys()];
      const agedTtlMs = 60 * 1000;
      store.set(key, { ...store.get(key)!, ttlMs: agedTtlMs });

      await refreshSsoRecoveryIntent(stateId, ttlSeconds);

      expect(store.get(key)!.ttlMs).toBe(agedTtlMs);
    });

    test("leaves the stored record untouched, so a refresh cannot write back a stale copy", async () => {
      const stateId = await createSsoRecoveryIntent(intentInput);
      const issuedCreatedAt = (await readSsoRecoveryIntent(stateId))!.createdAt;
      // A createdAt a refresh would visibly overwrite if it wrote the record back at all, rather than
      // one the issued value already satisfies.
      const staleCreatedAt = issuedCreatedAt - LINK_TTL_MS;

      await refreshSsoRecoveryIntent(stateId, pairedTtl(staleCreatedAt));

      expect((await readSsoRecoveryIntent(stateId))?.createdAt).toBe(issuedCreatedAt);
    });
  });
});
