import {
  advanceSteps,
  advanceToFreshStep,
  atTheSpendTogether,
  challenge,
  codeAt,
  cookiesOf,
  createUser,
  enrol,
  failedCount,
  twoFactorAudits,
  verifyBackupCode,
  verifyTotp,
  verifyTotpOverHttp,
} from "./__mocks__/two-factor-verify-integration";
import { createOTP } from "@better-auth/utils/otp";
import { symmetricEncrypt as betterAuthEncrypt } from "better-auth/crypto";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { startWhileLocked } from "@/integration/postgres-locks";
import { auth } from "@/modules/auth/lib/auth";
import { TOTP_OPTIONS, claimTotpStep, findTotpStep, totpKeyFromDecryptedSecret } from "./totp-step";

describe("reused authenticator codes (ENG-7599)", () => {
  test("a code accepted at one sign-in challenge is refused at the next, and counts toward the lockout", async () => {
    const userId = await createUser("cross@example.com");
    const secret = await enrol("cross@example.com");
    await advanceToFreshStep(userId, secret);

    expect((await verifyTotp(await challenge("cross@example.com"), codeAt(secret))).status).toBe(200);

    const replay = await verifyTotp(await challenge("cross@example.com"), codeAt(secret));
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ code: "INVALID_CODE" });
    expect(await failedCount(userId)).toBe(1);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({
        status: "failure",
        userId,
        newObject: expect.objectContaining({ failureReason: "replayed", verifiedWith: "authenticatorCode" }),
      }),
    ]);
  });

  test("an earlier step's code, still inside the window, is refused once a later one was accepted", async () => {
    const userId = await createUser("older@example.com");
    const secret = await enrol("older@example.com");
    // On to a step whose predecessor enrolment never claimed, with a code of its own.
    await advanceToFreshStep(userId, secret, { previousToo: true });
    const previous = codeAt(secret, -1);

    expect((await verifyTotp(await challenge("older@example.com"), codeAt(secret))).status).toBe(200);
    expect((await verifyTotp(await challenge("older@example.com"), previous)).status).toBe(401);
  });

  test("of two concurrent challenges with the same code, exactly one signs in", async () => {
    const userId = await createUser("race@example.com");
    const secret = await enrol("race@example.com");
    // Neither request finds the step enrolment claimed: both contend for a fresh one, whatever digits the
    // random secret gives.
    await advanceToFreshStep(userId, secret);
    const [first, second] = [await challenge("race@example.com"), await challenge("race@example.com")];

    const results = await atTheSpendTogether(userId, () => [
      verifyTotp(first, codeAt(secret)),
      verifyTotp(second, codeAt(secret)),
    ]);

    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([200, 401]);
    expect(await prisma.session.count()).toBe(1);
  });

  test("of two concurrent challenges with the same backup code, exactly one signs in and the code is spent", async () => {
    const userId = await createUser("backup-race@example.com");
    await enrol("backup-race@example.com");
    const { backupCodes } = await auth.api.viewBackupCodes({ body: { userId } });
    const [first, second] = [
      await challenge("backup-race@example.com"),
      await challenge("backup-race@example.com"),
    ];

    const results = await atTheSpendTogether(userId, () => [
      verifyBackupCode(first, backupCodes[0]),
      verifyBackupCode(second, backupCodes[0]),
    ]);

    // Both decrypted the same codes, so the other loses the compare-and-swap: refused, never a 500.
    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(await prisma.session.count()).toBe(1);
    const { backupCodes: left } = await auth.api.viewBackupCodes({ body: { userId } });
    expect(left).toHaveLength(backupCodes.length - 1);
    expect(left).not.toContain(backupCodes[0]);
  });

  test("a stored mixed-case code that happens to be all hex signs in typed as it is shown", async () => {
    const userId = await createUser("mixed-case@example.com");
    await enrol("mixed-case@example.com");
    // A Better Auth default code, as its raw enable route wrote them on releases that left it open.
    const { secretConfig } = await auth.$context;
    await prisma.twoFactor.update({
      where: { userId },
      data: {
        backupCodes: await betterAuthEncrypt({ key: secretConfig, data: JSON.stringify(["ABCDE-12345"]) }),
      },
    });

    const res = await verifyBackupCode(await challenge("mixed-case@example.com"), "ABCDE12345");

    expect(res.status).toBe(200);
    expect((await auth.api.viewBackupCodes({ body: { userId } })).backupCodes).toEqual([]);
  });

  test("a code used to sign in can't be used again at step-up with the session it created", async () => {
    const userId = await createUser("stepup@example.com");
    const secret = await enrol("stepup@example.com");
    await advanceToFreshStep(userId, secret);
    // A random secret can give two neighbouring steps the same digits (one in a million): move on until
    // this step's code and the next differ, or the step-up below would claim the later step at sign-in.
    while (codeAt(secret) === codeAt(secret, 1)) advanceSteps(1);
    const code = codeAt(secret);

    const signedIn = await verifyTotp(await challenge("stepup@example.com"), code);
    expect(signedIn.status).toBe(200);
    const sessionCookie = cookiesOf(signedIn);

    expect((await verifyTotp(sessionCookie, code)).status).toBe(401);
    // The next step's code still works there: the window is unchanged, only reuse is refused.
    expect((await verifyTotp(sessionCookie, codeAt(secret, 1))).status).toBe(200);
  });
});

describe("parity with Better Auth's verify (ADR 0065)", () => {
  test("the step finder matches exactly the codes Better Auth accepts", async () => {
    const userId = await createUser("parity@example.com");
    await enrol("parity@example.com");
    // A fixed secret on the pinned clock, so every offset below has its own code: a code outside the
    // window can't share the digits of one inside it and pass for it. Stored in the bare form every row
    // Formbricks writes uses (RFC 6238's test key); `codeAt` takes its base32 encoding.
    const rawSecret = "12345678901234567890";
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const { secretConfig } = await auth.$context;
    await prisma.twoFactor.update({
      where: { userId },
      data: { secret: await betterAuthEncrypt({ key: secretConfig, data: rawSecret }) },
    });
    advanceSteps(5);
    const offsets = [-3, -2, -1, 0, 1, 2, 3];
    expect(new Set(offsets.map((offset) => codeAt(secret, offset))).size).toBe(offsets.length);
    const cookie = cookiesOf(
      await verifyTotp(await challenge("parity@example.com"), codeAt(secret, -1)).then((res) => {
        expect(res.status).toBe(200);
        return res;
      })
    );
    const row = await prisma.twoFactor.findFirstOrThrow();
    const ctx = await auth.$context;
    const { symmetricDecrypt } = await import("better-auth/crypto");
    const key = totpKeyFromDecryptedSecret(
      await symmetricDecrypt({ key: ctx.secretConfig, data: row.secret })
    );
    // Better Auth's own check, called the way its verify-totp calls it. The route alone can't show a
    // widened window: the hook rewrites an out-of-window code before Better Auth sees it.
    const betterAuthAccepts = (code: string) => createOTP(key, TOTP_OPTIONS).verify(code);

    // Ascending steps, through the session (no lockout there): each in-window code claims a later step.
    for (const offset of [-3, -2, 0, 1, 2, 3]) {
      const code = codeAt(secret, offset);
      const found = (await findTotpStep(key, code)) !== null;
      const primitive = await betterAuthAccepts(code);
      const res = await verifyTotp(cookie, code);
      const accepted = res.status === 200;
      expect({ offset, accepted }).toEqual({ offset, accepted: Math.abs(offset) <= 1 });
      // A refusal is the wrong-code answer, never an endpoint failure.
      const errorCode = accepted ? undefined : ((await res.json()) as { code?: string }).code;
      expect({ offset, status: res.status, errorCode }).toEqual(
        accepted
          ? { offset, status: 200, errorCode: undefined }
          : { offset, status: 401, errorCode: "INVALID_CODE" }
      );
      expect({ offset, found }).toEqual({ offset, found: primitive });
      expect({ offset, primitive }).toEqual({ offset, primitive: accepted });
    }
  });
});

describe("claiming a step at sign-in", () => {
  // A lock taken by another challenge while this one waited for its attempt counter: the step stays free.
  test("on an account locked by the time of the claim, spends nothing and reports the lock", async () => {
    const userId = await createUser("claim-locked@example.com");
    await enrol("claim-locked@example.com");
    const { id, lastAcceptedStep } = await prisma.twoFactor.update({
      where: { userId },
      data: { lockedUntil: new Date(Date.now() + 60_000) },
    });
    const next = (lastAcceptedStep ?? 0) + 1;

    expect(await claimTotpStep(id, next, { atSignIn: true })).toBe("locked");
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { id } })).lastAcceptedStep).toBe(
      lastAcceptedStep
    );

    // Settings changes don't enforce the sign-in lock; once it ran out, sign-in claims again.
    expect(await claimTotpStep(id, next)).toBe("claimed");
    await prisma.twoFactor.update({ where: { id }, data: { lockedUntil: new Date(Date.now() - 1) } });
    expect(await claimTotpStep(id, next + 1, { atSignIn: true })).toBe("claimed");
    expect(await claimTotpStep(id, next + 1, { atSignIn: true })).toBe("used");
  });

  // The lock lands while the claim waits on the row: a claim that read the lock first and wrote after would
  // see no lock and spend the step; the lock condition in the write itself sees the committed lock.
  test("on an account locked while the claim waits on the row, spends nothing and reports the lock", async () => {
    const userId = await createUser("claim-racing-lock@example.com");
    await enrol("claim-racing-lock@example.com");
    const { id, lastAcceptedStep } = await prisma.twoFactor.findUniqueOrThrow({ where: { userId } });
    const next = (lastAcceptedStep ?? 0) + 1;

    const claim = await startWhileLocked(
      (tx) => tx.twoFactor.update({ where: { id }, data: { lockedUntil: new Date(Date.now() + 60_000) } }),
      () => claimTotpStep(id, next, { atSignIn: true })
    );

    expect(claim).toBe("locked");
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { id } })).lastAcceptedStep).toBe(
      lastAcceptedStep
    );
  });
});

describe("a challenge outliving a removal", () => {
  // Better Auth checks only the row: a removal that turned 2FA off but couldn't delete it must not let a
  // challenge issued before it sign in.
  test("signs nobody in once 2FA is off, by authenticator or backup code", async () => {
    const userId = await createUser("removed@example.com");
    const secret = await enrol("removed@example.com");
    const { backupCodes } = await auth.api.viewBackupCodes({ body: { userId } });
    await advanceToFreshStep(userId, secret);
    const [totpChallenge, backupChallenge] = [
      await challenge("removed@example.com"),
      await challenge("removed@example.com"),
    ];
    await prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } });

    expect((await verifyTotp(totpChallenge, codeAt(secret))).status).toBe(401);
    // The hook's refusal escapes `auth.api` as the error; the router answers it 400.
    await expect(verifyBackupCode(backupChallenge, backupCodes[0])).rejects.toMatchObject({
      body: { code: "BACKUP_CODES_NOT_ENABLED" },
    });
    expect(await prisma.session.count()).toBe(0);
  });
});

describe("a locked account, end to end (ENG-7599)", () => {
  // Better Auth answers the same way on its own; what this hook adds (refusing before it claims a step, so
  // a lock that runs out mid-request can't charge a valid code) is pinned by the unit test.
  test("is answered with the lock error without checking the code, and a valid code works once the lock runs out", async () => {
    const userId = await createUser("locked@example.com");
    const secret = await enrol("locked@example.com");
    await advanceToFreshStep(userId, secret);
    const { lastAcceptedStep } = await prisma.twoFactor.update({
      where: { userId },
      data: { lockedUntil: new Date(Date.now() + 60_000) },
    });

    const locked = await verifyTotpOverHttp(await challenge("locked@example.com"), codeAt(secret));

    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ code: "ACCOUNT_TEMPORARILY_LOCKED" });
    // The code wasn't checked, so its step is still free.
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).lastAcceptedStep).toEqual(
      lastAcceptedStep
    );
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({ newObject: expect.objectContaining({ failureReason: "locked" }) }),
    ]);

    await prisma.twoFactor.update({ where: { userId }, data: { lockedUntil: new Date(Date.now() - 1) } });
    const res = await verifyTotpOverHttp(await challenge("locked@example.com"), codeAt(secret));
    expect(res.status).toBe(200);
  });
});
