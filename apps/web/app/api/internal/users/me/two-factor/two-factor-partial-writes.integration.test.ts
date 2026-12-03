import {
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

    // Better Auth's first write (the flag), then the failure before it marks the row verified.
    vi.spyOn(auth.api, "verifyTOTP").mockImplementationOnce(async () => {
      await prisma.user.update({ where: { id: owner.userId }, data: { twoFactorEnabled: true } });
      throw new Error("connection reset");
    });

    expect((await confirm(cookie, codeAt(enrolled.body.data.secret))).status).toBe(500);
    // Not left with 2FA on and a pending row, which sign-in refuses: that would lock the user out.
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: false },
      row: { verified: false },
    });

    advanceSteps(1);
    const retried = await confirm(cookie, codeAt(enrolled.body.data.secret));
    expect(retried.status).toBe(200);
    expect(await state(owner.userId)).toMatchObject({
      user: { twoFactorEnabled: true },
      row: { verified: true },
    });
  });

  test("a removal whose disable turned the flag off and then failed is finished: row, old columns, sessions, mail", async () => {
    const owner = await seedOwner("partial-off");
    const { cookie: first } = await signIn(owner.email, owner.password);
    const { backupCodes, cookie } = await turnOn(owner, first);
    await signIn(owner.email, owner.password); // another device, past the challenge or not, holds a session
    await prisma.user.update({
      where: { id: owner.userId },
      data: { twoFactorSecret: "stale-secret", backupCodes: "stale-codes" },
    });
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
    expect(await sessionTokens(owner.userId)).toHaveLength(1);
    expect(twoFactorMails()).toEqual([expect.objectContaining({ emailType: "two_factor_disabled" })]);
  });

  test("a removal whose disable failed before any write fails, and 2FA stays on", async () => {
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
  });
});
