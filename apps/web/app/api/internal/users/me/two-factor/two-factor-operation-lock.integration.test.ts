import { callTwoFactorRoute, codeAt, removal, turnOn } from "./__mocks__/two-factor-integration";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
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

/** Longer than two of the lock's 250 ms retries: a second operation that could run would have by then. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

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
  // The spies on `auth.api` are this file's own; the module mocks of the shared setup stay.
  afterEach(() => {
    for (const name of ["verifyTOTP", "enableTwoFactor", "disableTwoFactor"] as const) {
      if (vi.isMockFunction(auth.api[name])) vi.mocked(auth.api[name]).mockRestore();
    }
  });

  test("a start-over waits for the confirmation in flight: the authenticator just confirmed keeps working", async () => {
    const owner = await seedOwner("lock-start");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await enroll(cookie, owner.password);
    expect(enrolled.status).toBe(201);
    const scanned = await factor(owner.userId);

    const verify = holdNextCall("verifyTOTP");
    const enable = vi.spyOn(auth.api, "enableTwoFactor");
    const confirmation = confirm(cookie, codeAt(enrolled.body.data.secret));
    await verify.reached;

    const startOver = enroll(cookie, owner.password);
    await settle();
    // Waiting for the lock, not replacing the secret the confirmation is verifying.
    expect(enable).not.toHaveBeenCalled();
    expect(await factor(owner.userId)).toEqual(scanned);

    verify.release();
    expect((await confirmation).status).toBe(200);
    const second = await startOver;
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

    const verify = holdNextCall("verifyTOTP");
    const confirmation = confirm(cookie, code);
    await verify.reached;

    // Read before the confirmation finished, 2FA is off and this would answer 409 two_factor_not_enabled.
    const turnOff = removal(cookie, { password: owner.password, code });
    await settle();
    expect(vi.mocked(auth.api.verifyTOTP)).toHaveBeenCalledOnce();

    verify.release();
    expect((await confirmation).status).toBe(200);
    // It ran after: it saw 2FA on (a read from before would have answered 409 two_factor_not_enabled) and went
    // on to check the code, where Better Auth found the session it was sent with gone, replaced by the
    // confirmation. Nothing was turned off.
    const refused = await turnOff;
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
    const disable = holdNextCall("disableTwoFactor");
    const turnOff = removal(cookie, { password: owner.password, backupCode: backupCodes[0] });
    await disable.reached;

    const confirmation = confirm(cookie, codeAt(secret, 1));
    await settle();
    // Still held by the removal: the confirmation hasn't checked its code.
    expect(verifyCalls).not.toHaveBeenCalled();

    disable.release();
    expect((await turnOff).status).toBe(204);
    // Nothing left to confirm once the removal has finished.
    const refused = await confirmation;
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
