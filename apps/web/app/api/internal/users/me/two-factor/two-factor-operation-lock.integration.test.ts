import { callTwoFactorRoute, codeAt, removal, turnOn } from "./__mocks__/two-factor-integration";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createCacheKey, getCacheService } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { seedOwner } from "@/integration/api-routes";
import { signIn } from "@/integration/oauth-flow";
import { cache } from "@/lib/cache";
import { auth } from "@/modules/auth/lib/auth";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";

/**
 * Two 2FA operations of one user overlapping (ENG-7727), against real Postgres and Valkey. Each test holds
 * the first operation just before its Better Auth call, while it holds the per-user lock, sends the second, and
 * checks the second neither starts nor decides anything until the first has finished. Without the lock the
 * second would read the state from before the first and act on it.
 */

type TBetterAuthCall = "verifyTOTP" | "enableTwoFactor" | "disableTwoFactor";

/** Holds the next call to `auth.api[name]` until `release()`; `reached` resolves once it is held. */
const holdNextCall = (name: TBetterAuthCall) => {
  const original = auth.api[name].bind(auth.api) as (...args: unknown[]) => Promise<unknown>;
  let reach = () => undefined as void;
  let release = () => undefined as void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(auth.api, name).mockImplementationOnce((async (...args: unknown[]) => {
    reach();
    await released;
    return original(...args);
  }) as never);
  return { reached, release };
};

/**
 * Watches the user's 2FA lock; `contended` resolves once a `tryLock` on it finds it held, i.e. the second
 * operation has reached the lock and is waiting for it. Awaited before the first is released, so a second
 * operation that never took the lock fails the test rather than passing on a slow runner.
 */
const watchLockContention = async (userId: string) => {
  const service = await getCacheService();
  if (!service.ok) throw new Error("the integration suite needs Valkey");
  const key = createCacheKey.twoFactor.operationLock(userId);
  const tryLock = service.data.tryLock.bind(service.data);
  let contend = () => undefined as void;
  const contended = new Promise<void>((resolve) => (contend = resolve));
  vi.spyOn(service.data, "tryLock").mockImplementation(async (lockKey, value, ttlMs) => {
    const result = await tryLock(lockKey, value, ttlMs);
    if (lockKey === key && result.ok && !result.data) contend();
    return result;
  });
  return { contended };
};

/**
 * Runs `first` until it is held at its Better Auth call, then sends `second` and waits until it is blocked on
 * the lock, runs `whileHeld`, and releases. On every path, a failed check included, the held call is released
 * and both requests are joined before this returns, so nothing keeps running into the next test.
 */
const overlap = async <A, B>({
  held,
  userId,
  first,
  second,
  whileHeld,
}: {
  held: ReturnType<typeof holdNextCall>;
  userId: string;
  first: () => Promise<A>;
  second: () => Promise<B>;
  whileHeld?: () => Promise<void> | void;
}): Promise<[A, B]> => {
  const firstRequest = first();
  firstRequest.catch(() => undefined);
  let secondRequest: Promise<B> | undefined;
  let failure: { error: unknown } | undefined;
  try {
    await Promise.race([
      held.reached,
      firstRequest.then(() => {
        throw new Error("the first request finished without reaching the held call");
      }),
    ]);
    const lock = await watchLockContention(userId);
    const started = second();
    secondRequest = started;
    started.catch(() => undefined);
    await Promise.race([
      lock.contended,
      started.then(() => {
        throw new Error("the second request finished without waiting for the lock");
      }),
    ]);
    await whileHeld?.();
  } catch (error) {
    failure = { error };
  }
  held.release();
  const [firstResult, secondResult] = await Promise.allSettled([firstRequest, secondRequest]);
  if (failure) throw failure.error;
  if (firstResult.status === "rejected") throw firstResult.reason;
  if (secondResult.status === "rejected") throw secondResult.reason;
  return [firstResult.value, secondResult.value as B];
};

const enroll = (cookie: string, password: string) =>
  callTwoFactorRoute(ENROLL, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment",
    body: { password },
    cookie,
  });

const confirm = (cookie: string, code: string) =>
  callTwoFactorRoute(CONFIRM, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment/confirmation",
    body: { code },
    cookie,
  });

const factor = (userId: string) =>
  prisma.twoFactor.findUnique({ where: { userId }, select: { secret: true, verified: true } });

describe("two 2FA operations of one user, overlapping", () => {
  // The spies on `auth.api` and the cache service are this file's own; the module mocks of the shared
  // setup stay.
  afterEach(async () => {
    for (const name of ["verifyTOTP", "enableTwoFactor", "disableTwoFactor"] as const) {
      if (vi.isMockFunction(auth.api[name])) vi.mocked(auth.api[name]).mockRestore();
    }
    const service = await getCacheService();
    if (service.ok && vi.isMockFunction(service.data.tryLock)) vi.mocked(service.data.tryLock).mockRestore();
  });

  test("a start-over waits for the confirmation in flight: the authenticator just confirmed keeps working", async () => {
    const owner = await seedOwner("lock-start");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await enroll(cookie, owner.password);
    expect(enrolled.status).toBe(201);
    const scanned = await factor(owner.userId);

    const enable = vi.spyOn(auth.api, "enableTwoFactor");
    const [confirmation, second] = await overlap({
      held: holdNextCall("verifyTOTP"),
      userId: owner.userId,
      first: () => confirm(cookie, codeAt(enrolled.body.data.secret)),
      second: () => enroll(cookie, owner.password),
      whileHeld: async () => {
        // Waiting for the lock, not replacing the secret the confirmation is verifying.
        expect(enable).not.toHaveBeenCalled();
        expect(await factor(owner.userId)).toEqual(scanned);
      },
    });

    expect(confirmation.status).toBe(200);
    // It decided from what the confirmation left: 2FA on.
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("two_factor_already_enabled");
    expect(enable).not.toHaveBeenCalled();
    expect(await factor(owner.userId)).toEqual({ secret: scanned?.secret, verified: true });
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
    });
  });

  test("a removal waits for the confirmation in flight, then decides from the 2FA it turned on", async () => {
    const owner = await seedOwner("lock-remove");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await enroll(cookie, owner.password);
    const code = codeAt(enrolled.body.data.secret);

    // Read before the confirmation finished, 2FA is off and this would answer 409 two_factor_not_enabled.
    const [confirmation, refused] = await overlap({
      held: holdNextCall("verifyTOTP"),
      userId: owner.userId,
      first: () => confirm(cookie, code),
      second: () => removal(cookie, { password: owner.password, code }),
      whileHeld: () => {
        expect(vi.mocked(auth.api.verifyTOTP)).toHaveBeenCalledOnce();
      },
    });

    expect(confirmation.status).toBe(200);
    // It ran after: it saw 2FA on (a read from before would have answered 409 two_factor_not_enabled) and went
    // on to check the code, where Better Auth found the session it was sent with gone, replaced by the
    // confirmation. Nothing was turned off.
    expect(refused.status).toBe(401);
    expect(vi.mocked(auth.api.verifyTOTP)).toHaveBeenCalledTimes(2);
    expect(await factor(owner.userId)).toMatchObject({ verified: true });
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
    });
  });

  test("a confirmation waits for the removal in flight: 2FA ends off with no row, never on without one", async () => {
    const owner = await seedOwner("lock-confirm");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { secret, backupCodes, cookie } = await turnOn(owner, first);

    const verifyCalls = vi.spyOn(auth.api, "verifyTOTP");
    const [turnOff, refused] = await overlap({
      held: holdNextCall("disableTwoFactor"),
      userId: owner.userId,
      first: () => removal(cookie, { password: owner.password, backupCode: backupCodes[0] }),
      second: () => confirm(cookie, codeAt(secret, 1)),
      whileHeld: () => {
        // Still held by the removal: the confirmation hasn't checked its code.
        expect(verifyCalls).not.toHaveBeenCalled();
      },
    });

    expect(turnOff.status).toBe(204);
    // Nothing left to confirm once the removal has finished.
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("two_factor_setup_not_started");
    expect(verifyCalls).not.toHaveBeenCalled();
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: false,
    });
  });

  test("every operation gives the lock back, whatever it answered", async () => {
    const owner = await seedOwner("lock-release");
    const { cookie } = await signIn(owner.email, owner.password);
    const key = createCacheKey.twoFactor.operationLock(owner.userId);

    expect((await enroll(cookie, "wrong-password-1")).status).toBe(422);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });
    expect((await enroll(cookie, owner.password)).status).toBe(201);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });
  });
});
