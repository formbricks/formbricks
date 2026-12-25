import {
  advanceSteps,
  callTwoFactorRoute,
  codeAt,
  removal,
  turnOn,
} from "./__mocks__/two-factor-integration";
import { describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { seedOwner } from "@/integration/api-routes";
import { handle, signIn } from "@/integration/oauth-flow";
import { applySetCookies } from "@/integration/set-cookies";
import { acquireLock } from "@/lib/cache/lock";
import { auth } from "@/modules/auth/lib/auth";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";

// The real lock, observed: which requests asked for the user's 2FA operation lock.
vi.mock("@/lib/cache/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cache/lock")>();
  return { ...actual, acquireLock: vi.fn(actual.acquireLock) };
});

describe("checking a code over HTTP with a session", () => {
  // Better Auth's verify-totp stays open over HTTP for the login form; with a session it would confirm a
  // pending setup with no licence check, audit, mail or sign-out of other sessions.
  test("Better Auth's HTTP verify-totp can't confirm a pending setup; the route then can, with the same code", async () => {
    const owner = await seedOwner("raw");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    const code = codeAt(enrolled.body.data.secret);

    const raw = await handle("/two-factor/verify-totp", {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ code }),
    });

    expect(raw.status).toBe(403);
    expect(await raw.json()).toMatchObject({ code: "TWO_FACTOR_VERIFY_SIGN_IN_ONLY" });
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: false,
    });
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toMatchObject({
      verified: false,
    });

    const confirmed = await callTwoFactorRoute(CONFIRM, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment/confirmation",
      body: { code },
      cookie,
    });
    expect(confirmed.status).toBe(200);
  });

  // With a session, Better Auth's verify routes check a code with no attempt budget, lockout or audit.
  test("with 2FA on, HTTP verify-totp and verify-backup-code refuse a session and spend nothing", async () => {
    const owner = await seedOwner("checker");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { secret, backupCodes, cookie } = await turnOn(owner, first);
    advanceSteps(1);
    const before = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: owner.userId } });
    const post = (path: string, code: string) =>
      handle(path, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ code }),
      });

    for (const [path, code] of [
      ["/two-factor/verify-totp", codeAt(secret)],
      ["/two-factor/verify-backup-code", backupCodes[0]],
    ] as const) {
      const response = await post(path, code);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "TWO_FACTOR_VERIFY_SIGN_IN_ONLY" });
    }

    // Neither the step nor the backup code was spent: both still turn 2FA off.
    expect(await prisma.twoFactor.findUniqueOrThrow({ where: { userId: owner.userId } })).toMatchObject({
      lastAcceptedStep: before.lastAcceptedStep,
      backupCodes: before.backupCodes,
    });
    const removed = await removal(cookie, { password: owner.password, backupCode: backupCodes[0] });
    expect(removed.status).toBe(204);
  });
});

describe("the second factor at removal", () => {
  // ENG-7598: the old turn-off checked backup codes against the `User` column, which sign-in never spends.
  test("a backup code spent at sign-in no longer turns 2FA off; an unused one does", async () => {
    const owner = await seedOwner("spent");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);

    const challenge = await auth.api.signInEmail({
      body: { email: owner.email, password: owner.password },
      asResponse: true,
    });
    const challengeCookie = applySetCookies("", challenge.headers);
    const signedIn = await auth.api.verifyBackupCode({
      body: { code: backupCodes[0] },
      headers: { cookie: challengeCookie },
      asResponse: true,
    });
    expect(signedIn.status).toBe(200);

    const refused = await removal(cookie, { password: owner.password, backupCode: backupCodes[0] });
    expect(refused.status).toBe(422);
    expect(refused.body.invalid_params).toEqual([expect.objectContaining({ name: "backupCode" })]);
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
    });

    expect((await removal(cookie, { password: owner.password, backupCode: backupCodes[1] })).status).toBe(
      204
    );
  });

  // ENG-7599: one column serves sign-in and settings, so the code that confirmed the setup can't turn it off.
  test("the authenticator code that confirmed the setup is refused at removal; the next one works", async () => {
    const owner = await seedOwner("stepup");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { secret, cookie } = await turnOn(owner, first);

    const replay = await removal(cookie, { password: owner.password, code: codeAt(secret) });
    expect(replay.status).toBe(422);
    expect(replay.body.invalid_params).toEqual([expect.objectContaining({ name: "code" })]);

    // Confirmation can claim the step after the one it matched (the window takes N+1), so go past both.
    advanceSteps(2);
    expect((await removal(cookie, { password: owner.password, code: codeAt(secret) })).status).toBe(204);
  });

  // SSO recovery sets identityProvider on a verified owner who keeps their password and 2FA.
  test("an owner whose account SSO recovery linked can still turn 2FA off", async () => {
    const owner = await seedOwner("linked");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);
    await prisma.user.update({ where: { id: owner.userId }, data: { identityProvider: "google" } });

    expect((await removal(cookie, { password: owner.password, backupCode: backupCodes[0] })).status).toBe(
      204
    );
  });

  // A wrong password must not spend the backup code it came with.
  test("a wrong password leaves the backup code unspent", async () => {
    const owner = await seedOwner("wrongpw");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);

    const refused = await removal(cookie, { password: "Not-the-Password-1", backupCode: backupCodes[0] });
    expect(refused.status).toBe(422);
    expect(refused.body.invalid_params).toEqual([expect.objectContaining({ name: "password" })]);

    expect((await removal(cookie, { password: owner.password, backupCode: backupCodes[0] })).status).toBe(
      204
    );
  });

  // The winner is held inside Better Auth's disable, holding the user's 2FA lock, until the other request
  // has asked for that lock: the two provably overlap. The loser then runs after the winner, and finds 2FA
  // already off (409) or, once the winner has replaced the session it was sent with, no session (401).
  // Never a second removal, and never a 500.
  test("one backup code sent twice at once turns 2FA off once and refuses the other", async () => {
    const owner = await seedOwner("race");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);
    const lockKey = createCacheKey.twoFactor.operationLock(owner.userId);
    const lockRequests = () => vi.mocked(acquireLock).mock.calls.filter(([key]) => key === lockKey).length;
    // Turning 2FA on took the lock too.
    const lockRequestsBefore = lockRequests();

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disable = auth.api.disableTwoFactor;
    vi.spyOn(auth.api, "disableTwoFactor").mockImplementationOnce(async (input) => {
      await held;
      return disable(input);
    });
    const requests: ReturnType<typeof removal>[] = [];
    // Each request is handled from the start, so one that fails while the test still waits is never unhandled.
    const joined: Promise<unknown>[] = [];
    const send = () => {
      const request = removal(cookie, { password: owner.password, backupCode: backupCodes[0] });
      requests.push(request);
      joined.push(request.catch(() => undefined));
    };

    try {
      send();
      await vi.waitFor(() => expect(auth.api.disableTwoFactor).toHaveBeenCalledOnce(), { timeout: 5_000 });
      send();
      await vi.waitFor(() => expect(lockRequests()).toBe(lockRequestsBefore + 2), { timeout: 5_000 });
      // The second request reached the lock while the first still held it.
      expect(auth.api.disableTwoFactor).toHaveBeenCalledOnce();
    } finally {
      release();
      await Promise.all(joined);
      vi.mocked(auth.api.disableTwoFactor).mockRestore();
    }

    const [winner, loser] = await Promise.all(requests);
    expect(winner.status).toBe(204);
    expect(["401", "409 two_factor_not_enabled"]).toContain(
      loser.status === 409 ? `409 ${loser.body?.code}` : String(loser.status)
    );
    expect(await prisma.twoFactor.count({ where: { userId: owner.userId } })).toBe(0);
  });
});
