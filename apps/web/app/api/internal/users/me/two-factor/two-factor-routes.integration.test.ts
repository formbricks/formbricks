import { generateSync } from "otplib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { flushAfter } from "@/integration/after";
import { callRoute, seedOwner } from "@/integration/api-routes";
import { handle, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { getTranslate } from "@/lingodotdev/server";
import { auth } from "@/modules/auth/lib/auth";
import * as auditHandler from "@/modules/ee/audit-logs/lib/handler";
import * as email from "@/modules/email/lib/account-security-emails";
import { sendEmail } from "@/modules/email/lib/send-email";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";
import { POST as REMOVE } from "./removal/route";

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// The mails go out with `after()`; `callRoute` below runs that work once the route has answered.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
// The licence is a deployment fact the suite doesn't set up; turning 2FA off never asks for it anyway.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsTwoFactorAuthEnabled: vi.fn(async () => true),
}));
// The real sender and template, with the transport replaced: what reaches it is what would be mailed.
vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: vi.fn(async () => true) }));
// The route's audit entry, as the wrapper hands it over.
vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEvent: vi.fn(async () => undefined),
}));
vi.mock("@/modules/email/lib/account-security-emails", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/email/lib/account-security-emails")>();
  return { ...actual, sendTwoFactorChangedEmail: vi.fn(actual.sendTwoFactorChangedEmail) };
});

/**
 * The three 2FA routes against real Postgres and Valkey, through the real `auth` instance and its verify
 * hooks (ENG-1825): the setup flow end to end, other sessions signed out and the current one kept with its
 * new token, the mails, a backup code spent at sign-in refused at removal (ENG-7598), a code used at
 * confirmation refused at removal (ENG-7599 step-up), and a backup code spent twice at once.
 *
 * The clock is pinned (`Date` only) a few seconds into a TOTP step, so every code belongs to a known step.
 */
const PERIOD_MS = 30_000;
const T0 = Math.ceil(Date.parse("2026-12-02T00:00:00Z") / PERIOD_MS) * PERIOD_MS + 5_000;

const codeAt = (secret: string, stepsFromNow = 0): string =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + 30 * stepsFromNow });
const advanceSteps = (steps: number) => vi.setSystemTime(Date.now() + steps * PERIOD_MS);

/** A route call, then the work it handed to `after()`, which runs once the response is sent. */
const callTwoFactorRoute = async (...args: Parameters<typeof callRoute>) => {
  const response = await callRoute(...args);
  await flushAfter();
  return response;
};

/** The `Cookie` header a browser holds after the response set its cookies on top of `cookie`. */
const applySetCookies = (cookie: string, headers: Headers): string => {
  const jar = new Map(
    cookie
      .split("; ")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const)
  );
  for (const setCookie of headers.getSetCookie()) {
    const pair = setCookie.split(";")[0];
    jar.set(pair.slice(0, pair.indexOf("=")), pair);
  }
  return [...jar.values()].join("; ");
};

// Better Auth's `token` is the Prisma model's `sessionToken`.
const sessionTokens = async (userId: string) =>
  (await prisma.session.findMany({ where: { userId }, select: { sessionToken: true } })).map(
    ({ sessionToken }) => sessionToken
  );

const twoFactorMails = () =>
  vi
    .mocked(sendEmail)
    .mock.calls.map(([mail]) => mail)
    .filter((mail) => mail.emailType === "two_factor_enabled" || mail.emailType === "two_factor_disabled");

/** A user with 2FA on through the routes. Returns the secret, the backup codes and the current cookie. */
const turnOn = async (owner: { email: string; password: string }, cookie: string) => {
  const enrolled = await callTwoFactorRoute(ENROLL, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment",
    body: { password: owner.password },
    cookie,
  });
  expect(enrolled.status).toBe(201);
  const { secret } = enrolled.body.data as { secret: string };

  const confirmed = await callTwoFactorRoute(CONFIRM, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment/confirmation",
    body: { code: codeAt(secret) },
    cookie,
  });
  expect(confirmed.status).toBe(200);
  return {
    secret,
    backupCodes: confirmed.body.data.backupCodes as string[],
    cookie: applySetCookies(cookie, confirmed.headers),
    confirmed,
  };
};

const removal = (cookie: string, body: Record<string, string>) =>
  callTwoFactorRoute(REMOVE, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/removal",
    body,
    cookie,
  });

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  vi.mocked(sendEmail).mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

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
    // which still says 2FA is on.
    await prisma.$transaction([
      prisma.twoFactor.deleteMany({ where: { userId: owner.userId } }),
      prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: false } }),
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
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toMatchObject({
      twoFactorEnabled: true,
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

    advanceSteps(1);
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

  // The loser finds the code spent (422), 2FA already off (409), or, once the winner has replaced the session
  // it was sent with, no session at all (401). Never a second removal, and never a 500.
  test("one backup code sent twice at once turns 2FA off once and refuses the other", async () => {
    const owner = await seedOwner("race");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);

    const outcomes = (
      await Promise.all([
        removal(cookie, { password: owner.password, backupCode: backupCodes[0] }),
        removal(cookie, { password: owner.password, backupCode: backupCodes[0] }),
      ])
    )
      // A 409 counts only for this reason.
      .map(({ status, body }) => (status === 409 ? `409 ${body?.code}` : String(status)))
      .sort();

    expect(outcomes[0]).toBe("204");
    expect(["401", "409 two_factor_not_enabled", "422"]).toContain(outcomes[1]);
  });
});
