import {
  PERIOD_MS,
  advanceSteps,
  callTwoFactorRoute,
  codeAt,
  removal,
  sessionTokens,
  turnOn,
  twoFactorMails,
} from "./__mocks__/two-factor-integration";
import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { seedOwner } from "@/integration/api-routes";
import { signIn } from "@/integration/oauth-flow";
import { applySetCookies } from "@/integration/set-cookies";
import { auth } from "@/modules/auth/lib/auth";
import { sendEmail } from "@/modules/email/lib/send-email";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";

/**
 * Better Auth's 2FA writes aren't atomic, against real Postgres. Each test lets Better Auth's call make its
 * first write and then fail, as a dropped connection would, and checks the route leaves the account in a
 * state the user can sign in with and finish from.
 */

const confirm = (cookie: string, code: string) =>
  callTwoFactorRoute(CONFIRM, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment/confirmation",
    body: { code },
    cookie,
  });

const enrollOwner = async (name: string) => {
  const owner = await seedOwner(name);
  const { cookie } = await signIn(owner.email, owner.password);
  const enrolled = await callTwoFactorRoute(ENROLL, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment",
    body: { password: owner.password },
    cookie,
  });
  expect(enrolled.status).toBe(201);
  return { owner, cookie, secret: enrolled.body.data.secret as string };
};

const state = async (userId: string) => ({
  user: await prisma.user.findUnique({
    where: { id: userId },
    select: { twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
  }),
  row: await prisma.twoFactor.findUnique({ where: { userId }, select: { verified: true } }),
});

describe("a Better Auth 2FA call that fails after its first write", () => {
  afterEach(() => {
    for (const name of ["verifyTOTP", "disableTwoFactor"] as const) {
      if (vi.isMockFunction(auth.api[name])) vi.mocked(auth.api[name]).mockRestore();
    }
  });

  test("a confirmation whose verify set the flag and then failed turns it back off; the next code confirms", async () => {
    const owner = await seedOwner("partial-on");
    const { cookie } = await signIn(owner.email, owner.password);
    const enrolled = await callTwoFactorRoute(ENROLL, {
      method: "POST",
      path: "/api/internal/users/me/two-factor/enrollment",
      body: { password: owner.password },
      cookie,
    });
    expect(enrolled.status).toBe(201);

    // What our verify hook writes first (the step the code claimed), then Better Auth's first write (the
    // flag), then the failure before it marks the row verified.
    vi.spyOn(auth.api, "verifyTOTP").mockImplementationOnce(async () => {
      await prisma.twoFactor.update({
        where: { userId: owner.userId },
        data: { lastAcceptedStep: Math.floor(Date.now() / PERIOD_MS) },
      });
      await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: true } });
      throw new Error("connection reset");
    });

    const code = codeAt(enrolled.body.data.secret);
    expect((await confirm(cookie, code)).status).toBe(500);
    // Not left with 2FA on and a pending row, which sign-in refuses: that would lock the user out.
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: false },
      row: { verified: false },
    });
    // The undo keeps the claimed step, so the code that got this far can't confirm the setup again.
    expect((await confirm(cookie, code)).status).toBe(422);
    expect(await state(owner.userId)).toMatchObject({ user: { twoFactorEnabled: false } });

    advanceSteps(2);
    const retried = await confirm(cookie, codeAt(enrolled.body.data.secret));
    expect(retried.status).toBe(200);
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: true },
      row: { verified: true },
    });
  });

  test("a confirmation whose verify finished every write and then failed is finished: codes, columns, sign-out, mail", async () => {
    const { owner, cookie, secret } = await enrollOwner("done-then-failed");
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "stale-secret", backupCodes: "stale-codes" },
    });
    vi.mocked(sendEmail).mockClear();

    // Better Auth's every write (flag, session, row verified), then a failure on the way out.
    const verifyTOTP = auth.api.verifyTOTP.bind(auth.api) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(auth.api, "verifyTOTP").mockImplementationOnce(async (...args: unknown[]) => {
      await verifyTOTP(...args);
      throw new Error("connection reset");
    });

    const confirmed = await confirm(cookie, codeAt(secret));

    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.backupCodes).toHaveLength(10);
    expect(await state(owner.userId)).toEqual({
      user: { twoFactorEnabled: true, twoFactorSecret: null, backupCodes: null },
      row: { verified: true },
    });
    // The new session's cookie was lost with the throw, so none is kept.
    expect(await sessionTokens(owner.userId)).toHaveLength(0);
    expect(twoFactorMails()).toEqual([expect.objectContaining({ emailType: "two_factor_enabled" })]);
  });

  test("2FA left on with only a pending row (an undo that failed too) is undone by the next 2FA request", async () => {
    const { owner, cookie, secret } = await enrollOwner("stuck-on");
    await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: true } });

    // Not "already on": the confirmation turns it off first, then confirms the setup with the next code.
    const confirmed = await confirm(cookie, codeAt(secret));

    expect(confirmed.status).toBe(200);
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: true },
      row: { verified: true },
    });
  });

  test("a removal on an account left on with only a pending row finds 2FA off, and changes nothing else", async () => {
    const { owner, cookie } = await enrollOwner("stuck-on-removal");
    await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: true } });

    const removed = await removal(cookie, { password: owner.password, code: "123456" });

    expect(removed.status).toBe(409);
    expect(removed.body.code).toBe("two_factor_not_enabled");
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: false },
      row: { verified: false },
    });
  });

  test("a removal whose disable turned the flag off and then failed is finished: row, old columns, sessions, mail", async () => {
    const owner = await seedOwner("partial-off");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);
    // Another device, signed in through the challenge with a backup code of its own.
    const challenge = await auth.api.signInEmail({
      body: { email: owner.email, password: owner.password },
      asResponse: true,
    });
    const otherDevice = await auth.api.verifyBackupCode({
      body: { code: backupCodes[1] },
      headers: { cookie: applySetCookies("", challenge.headers) },
      asResponse: true,
    });
    expect(otherDevice.status).toBe(200);
    expect(await sessionTokens(owner.userId)).toHaveLength(2);
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "stale-secret", backupCodes: "stale-codes" },
    });
    const callerToken = (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.session.token;
    vi.mocked(sendEmail).mockClear();

    // Better Auth's first write (the flag), then the failure before it deletes the row.
    vi.spyOn(auth.api, "disableTwoFactor").mockImplementationOnce(async () => {
      await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: false } });
      throw new Error("connection reset");
    });

    const removed = await removal(cookie, { password: owner.password, backupCode: backupCodes[0] });

    expect(removed.status).toBe(204);
    expect(await state(owner.userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: null,
    });
    // Better Auth never got to replace the session: the caller's is kept, the other device's is gone.
    expect(callerToken).toEqual(expect.any(String));
    expect(await sessionTokens(owner.userId)).toEqual([callerToken]);
    expect(twoFactorMails()).toEqual([expect.objectContaining({ emailType: "two_factor_disabled" })]);
  });

  // The backup code was spent before the disable ran. This session keeps a one-shot proof of it
  // (`removal-proof.ts`), so retrying with the same code turns 2FA off; elsewhere the code stays spent.
  test("a removal whose disable failed before its first write fails, 2FA stays on, and the same session's retry with that code turns it off", async () => {
    const owner = await seedOwner("failed-off");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);

    vi.spyOn(auth.api, "disableTwoFactor").mockRejectedValueOnce(new Error("connection reset"));

    expect((await removal(cookie, { password: owner.password, backupCode: backupCodes[0] })).status).toBe(
      500
    );
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: true },
      row: { verified: true },
    });

    const retried = await removal(cookie, { password: owner.password, backupCode: backupCodes[0] });
    expect(retried.status).toBe(204);
    expect(await state(owner.userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: null,
    });
  });
});
