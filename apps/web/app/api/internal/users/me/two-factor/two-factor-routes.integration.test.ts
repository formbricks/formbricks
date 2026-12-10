import {
  advanceSteps,
  callTwoFactorRoute,
  codeAt,
  removal,
  sessionTokens,
  turnOn,
  twoFactorMails,
} from "./__mocks__/two-factor-integration";
import { describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { seedOwner } from "@/integration/api-routes";
import { handle, signIn } from "@/integration/oauth-flow";
import { applySetCookies } from "@/integration/set-cookies";
import { acquireLock } from "@/lib/cache/lock";
import { getTranslate } from "@/lingodotdev/server";
import { auth } from "@/modules/auth/lib/auth";
import * as auditHandler from "@/modules/ee/audit-logs/lib/handler";
import * as email from "@/modules/email/lib/account-security-emails";
import { sendEmail } from "@/modules/email/lib/send-email";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";

// The real lock, observed: which requests asked for the user's 2FA operation lock.
vi.mock("@/lib/cache/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cache/lock")>();
  return { ...actual, acquireLock: vi.fn(actual.acquireLock) };
});

/**
 * The three 2FA routes against real Postgres and Valkey, through the real `auth` instance and its verify
 * hooks (ENG-1825): the setup flow end to end, other sessions signed out and the current one kept with its
 * new token, the mails, a backup code spent at sign-in refused at removal (ENG-7598), a code used at
 * confirmation refused at removal (ENG-7599 step-up), and a backup code spent twice at once.
 *
 * The clock is pinned (`Date` only) a few seconds into a TOTP step, so every code belongs to a known step.
 */

describe("turning 2FA on and off through the routes", () => {
  test("a setup confirms, signs the other sessions out, keeps this one under its new token and mails the user", async () => {
    const owner = await seedOwner("on");
    await prisma.user.update({ where: { id: owner.userId }, data: { locale: "de-DE" } });
    const { cookie } = await signIn(owner.email, owner.password);
    await signIn(owner.email, owner.password); // another device
    expect(await sessionTokens(owner.userId)).toHaveLength(2);

    const enrolled = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(enrolled.status).toBe(201);
    expect(enrolled.body.data.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
    // Starting a setup changes nothing for sign-in: no mail, nobody signed out.
    expect(twoFactorMails()).toEqual([]);
    expect(await sessionTokens(owner.userId)).toHaveLength(2);
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toMatchObject({
      verified: false,
    });

    const initiating = await auth.api.getSession({ headers: new Headers({ cookie }) });
    const confirmed = await callTwoFactorRoute(CONFIRM, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment/confirmation",
      body: { code: codeAt(enrolled.body.data.secret) },
      cookie,
    });

    expect(confirmed.status).toBe(200);
    const backupCodes = confirmed.body.data.backupCodes as string[];
    expect(backupCodes).toHaveLength(10);
    for (const code of backupCodes) expect(code).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
    });

    // One session left: the one Better Auth minted for this browser, whose cookie came back.
    const remaining = await sessionTokens(owner.userId);
    expect(remaining).toHaveLength(1);
    const newCookie = applySetCookies(cookie, confirmed.headers);
    expect(newCookie).toContain(encodeURIComponent(remaining[0]).slice(0, 16));
    const session = await auth.api.getSession({ headers: new Headers({ cookie: newCookie }) });
    expect(session?.session.token).toBe(remaining[0]);
    // A new session, not the one the setup was confirmed from.
    expect(initiating?.session.token).toEqual(expect.any(String));
    expect(remaining[0]).not.toBe(initiating?.session.token);

    expect(email.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.userId, locale: "de-DE", change: "enabled" })
    );
    // In the user's locale, not the instance default.
    const subject = (await getTranslate("de-DE"))("emails.two_factor_enabled_email_subject");
    expect(subject).not.toBe((await getTranslate("en-US"))("emails.two_factor_enabled_email_subject"));
    expect(twoFactorMails()).toEqual([
      expect.objectContaining({ emailType: "two_factor_enabled", to: owner.email, subject }),
    ]);
  });

  test("a confirmation that mints no session keeps this one: a session cached before a pre-6.3 removal", async () => {
    const owner = await seedOwner("stale");
    const { cookie: signedIn } = await signIn(owner.email, owner.password);
    const { cookie } = await turnOn(owner, signedIn);
    const current = (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.session.token;
    expect(current).toBeDefined();
    // The pre-6.3 removal wrote the database only: the flag and the row, not this session's cached user,
    // which still says 2FA is on. It left old setup columns from before 6.3 behind, as a 5.2 turn-off did.
    await prisma.$transaction([
      prisma.twoFactor.deleteMany({ where: { userId: owner.userId } }),
      prisma.user.update({
        where: { id: owner.userId },
        data: { twoFactorEnabled: false, twoFactorSecret: "legacy-secret", backupCodes: "legacy-codes" },
      }),
    ]);
    await signIn(owner.email, owner.password); // another device, with the password alone now
    expect(await sessionTokens(owner.userId)).toHaveLength(2);

    const enrolled = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(enrolled.status).toBe(201);
    advanceSteps(1);
    const confirmed = await callTwoFactorRoute(CONFIRM, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment/confirmation",
      body: { code: codeAt(enrolled.body.data.secret) },
      cookie,
    });

    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.backupCodes).toHaveLength(10);
    // The path under test: Better Auth saw 2FA on in the cached user and minted no session.
    expect(confirmed.headers.getSetCookie().some((c) => c.split("=")[0].endsWith("session_token"))).toBe(
      false
    );
    // Sign-in asks for the second factor, and the old columns are gone, so the fallback can't copy them back.
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
      twoFactorSecret: null,
      backupCodes: null,
    });
    // The other device is signed out; this one keeps its session and stays signed in.
    expect(await sessionTokens(owner.userId)).toEqual([current]);
    expect((await auth.api.getSession({ headers: new Headers({ cookie }) }))?.session.token).toBe(current);
  });

  test("turning off with a backup code clears every store, signs the other sessions out and mails the user", async () => {
    const owner = await seedOwner("off");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);
    // Another device, signed in through the challenge with a backup code of its own.
    const challenge = await auth.api.signInEmail({
      body: { email: owner.email, password: owner.password },
      asResponse: true,
    });
    const otherDevice = await auth.api.verifyBackupCode({
      body: { code: backupCodes[0] },
      headers: { cookie: applySetCookies("", challenge.headers) },
      asResponse: true,
    });
    expect(otherDevice.status).toBe(200);
    expect(await sessionTokens(owner.userId)).toHaveLength(2);
    // Old data from before 6.3, which the removal must not leave for the fallback to copy back.
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "stale-secret", backupCodes: "stale-codes" },
    });
    vi.mocked(sendEmail).mockClear();

    const removed = await removal(cookie, {
      password: owner.password,
      backupCode: backupCodes[3].toUpperCase(),
    });

    expect(removed.status).toBe(204);
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: false,
      twoFactorSecret: null,
      backupCodes: null,
    });
    // The other device is signed out; this browser keeps a session, under the token whose cookie came back.
    const remaining = await sessionTokens(owner.userId);
    expect(remaining).toHaveLength(1);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: applySetCookies(cookie, removed.headers) }),
    });
    expect(session?.session.token).toBe(remaining[0]);
    // Past the 5-minute cookie cache, which answers from the cookie alone until it expires.
    expect(
      await auth.api.getSession({
        headers: new Headers({ cookie: applySetCookies("", otherDevice.headers) }),
        query: { disableCookieCache: true },
      })
    ).toBeNull();
    expect(twoFactorMails()).toEqual([
      expect.objectContaining({ emailType: "two_factor_disabled", to: owner.email }),
    ]);
    expect(vi.mocked(auditHandler.queueAuditEvent).mock.calls.at(-1)?.[0]).toMatchObject({
      action: "updated",
      targetType: "twoFactorAuth",
      status: "success",
      userId: owner.userId,
      targetId: owner.userId,
      oldObject: { twoFactorAuth: "enabled" },
      newObject: { twoFactorAuth: "disabled", verifiedWith: "backupCode" },
    });
  });

  test("confirming clears the setup columns from before 6.3", async () => {
    const owner = await seedOwner("legacy-cols");
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "abandoned-secret", backupCodes: "abandoned-codes" },
    });
    const { cookie } = await signIn(owner.email, owner.password);

    await turnOn(owner, cookie);

    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
      twoFactorSecret: null,
      backupCodes: null,
    });
  });

  // The cleanup runs before Better Auth checks the code, so even a refused code leaves no old setup behind.
  test("a confirmation clears abandoned setup columns before the code is checked", async () => {
    const owner = await seedOwner("legacy-cols-early");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(enrolled.status).toBe(201);
    const { secret } = enrolled.body.data as { secret: string };
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "abandoned-secret", backupCodes: "abandoned-codes" },
    });
    const right = codeAt(secret);
    const wrong = `${(Number(right[0]) + 1) % 10}${right.slice(1)}`;

    const refused = await callTwoFactorRoute(CONFIRM, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment/confirmation",
      body: { code: wrong },
      cookie,
    });

    expect(refused.status).toBe(422);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: false,
      twoFactorSecret: null,
      backupCodes: null,
    });
  });

  // Left by a confirmation whose flag write failed: verified, a step claimed, 2FA off.
  test("starting over clears a verified row while 2FA is off, even one that accepted a code", async () => {
    const owner = await seedOwner("stuck");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { cookie } = await turnOn(owner, first);
    await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: false } });
    const stuck = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: owner.userId } });
    expect(stuck).toMatchObject({ verified: true, lastAcceptedStep: expect.anything() });

    const wrong = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: "Wrong-Password-1" },
      cookie,
    });
    expect(wrong.status).toBe(422);
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toMatchObject({
      id: stuck.id,
    });

    const restarted = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(restarted.status).toBe(201);
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toMatchObject({
      verified: false,
      lastAcceptedStep: null,
    });
  });

  // A 6.2 setup written beside a 6.3 pending row during a mixed rollout: a live factor in the old columns. A
  // session alone must not turn it off by way of the undo of a failed confirmation.
  test("a pending setup beside a live setup from before 6.3 keeps 2FA on, and a start-over is refused", async () => {
    const owner = await seedOwner("legacy-pending");
    const { cookie } = await signIn(owner.email, owner.password);
    const started = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(started.status).toBe(201);
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorEnabled: true, twoFactorSecret: "legacy-secret", backupCodes: "legacy-codes" },
    });

    const restarted = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });

    expect(restarted.status).toBe(409);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
      twoFactorSecret: "legacy-secret",
      backupCodes: "legacy-codes",
    });
    expect(await prisma.twoFactor.findUnique({ where: { userId: owner.userId } })).toMatchObject({
      verified: false,
    });
  });

  test("a mail that fails to send doesn't fail the change", async () => {
    const owner = await seedOwner("mailfail");
    const { cookie } = await signIn(owner.email, owner.password);
    vi.mocked(sendEmail).mockRejectedValue(new Error("SMTP down"));

    const { confirmed } = await turnOn(owner, cookie);

    expect(confirmed.status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
    });
  });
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
