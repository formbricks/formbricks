import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { symmetricEncrypt as betterAuthEncrypt } from "better-auth/crypto";
import { generateSync } from "otplib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { hashSecret, symmetricEncrypt } from "@/lib/crypto";
import { auth } from "@/modules/auth/lib/auth";
import { generateTotpSecret } from "@/modules/auth/lib/totp";
import * as auditHandler from "@/modules/ee/audit-logs/lib/handler";
import { runWithSsoRequestContext } from "@/modules/ee/sso/lib/sso-request-context";
import { copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { TOTP_OPTIONS, findTotpStep, totpKeyFromDecryptedSecret } from "./totp-step";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>();
  return { ...actual, queueAuditEventBackground: vi.fn() };
});

/**
 * The verify hooks against real Postgres and Valkey, through the real `auth` instance (ENG-7599, ADR 0065):
 * a reused authenticator code is refused across challenges, concurrently and at step-up; the step finder
 * agrees with Better Auth's verify; an unreadable setup gets the coded error without touching the lockout;
 * and a setup that only lives in the old `User` columns is copied on first use, insert-only.
 *
 * The clock is pinned (`Date` only) a few seconds into a TOTP step, so every code below belongs to a known
 * step and nothing crosses a boundary mid-test.
 */
const PASSWORD = "Verify-Hooks-Passw0rd!";
/** The integration harness's app origin, as in native-endpoints.integration.test.ts. */
const ORIGIN = "http://localhost:3000";
const PERIOD_MS = 30_000;
const T0 = Math.ceil(Date.parse("2026-12-01T00:00:00Z") / PERIOD_MS) * PERIOD_MS + 5_000;

const cookiesOf = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/** The code for `stepsFromNow` steps away from the pinned clock. */
const codeAt = (secret: string, stepsFromNow = 0): string =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + 30 * stepsFromNow });

const advanceSteps = (steps: number) => vi.setSystemTime(Date.now() + steps * PERIOD_MS);

const createUser = async (email: string): Promise<string> => {
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Verify" }, asResponse: true });
  return (await prisma.user.update({ where: { email }, data: { emailVerified: true } })).id;
};

/** Enrols TOTP through Better Auth (claiming the current step) and returns the base32 secret. */
const enrol = async (email: string): Promise<string> => {
  const cookie = cookiesOf(
    await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true })
  );
  const enrolled = await auth.api.enableTwoFactor({ body: { password: PASSWORD }, headers: { cookie } });
  if (enrolled.method !== "totp") throw new Error(`expected a TOTP enrolment, got "${enrolled.method}"`);
  const secret = /[?&]secret=([^&]+)/.exec(enrolled.totpURI)?.[1] as string;
  await auth.api.verifyTOTP({ body: { code: codeAt(secret) }, headers: { cookie } });
  await prisma.session.deleteMany();
  return secret;
};

/** A fresh sign-in challenge: the password step's cookies. */
const challenge = async (email: string): Promise<string> => {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(await res.clone().json()).toMatchObject({ twoFactorRedirect: true });
  return cookiesOf(res);
};

const verifyTotp = (cookie: string, code: string) =>
  auth.api.verifyTOTP({ body: { code }, headers: { cookie }, asResponse: true });

/**
 * The same verify over HTTP, the way the login form sends it. A before hook that throws escapes
 * `auth.api.*` as an `APIError`; only the router turns it into the response the browser reads.
 */
const verifyOverHttp =
  (route: "verify-totp" | "verify-backup-code") =>
  (cookie: string, code: string): Promise<Response> =>
    runWithSsoRequestContext(() =>
      auth.handler(
        new Request(`${ORIGIN}/api/auth/two-factor/${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, cookie },
          body: JSON.stringify({ code }),
        })
      )
    );
const verifyTotpOverHttp = verifyOverHttp("verify-totp");
const verifyBackupCodeOverHttp = verifyOverHttp("verify-backup-code");

const verifyBackupCode = (cookie: string, code: string) =>
  auth.api.verifyBackupCode({ body: { code }, headers: { cookie }, asResponse: true });

const failedCount = async (userId: string) =>
  (await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).failedVerificationCount;

const twoFactorAudits = () =>
  vi
    .mocked(auditHandler.queueAuditEventBackground)
    .mock.calls.map(([event]) => event)
    .filter((event) => event.action === "twoFactorAttempted");

/** A 2FA user from before 6.3: the old columns only, no `TwoFactor` row. */
const createLegacyUser = async (
  email: string,
  encryptionKey = ENCRYPTION_KEY,
  secret = generateTotpSecret()
) => {
  const password = await hashSecret(PASSWORD);
  const user = await prisma.user.create({
    data: {
      email,
      name: "Legacy",
      emailVerified: true,
      password,
      twoFactorEnabled: true,
      twoFactorSecret: symmetricEncrypt(secret, encryptionKey),
      backupCodes: symmetricEncrypt(JSON.stringify(["aaaaabbbbb", null, "cccccddddd"]), encryptionKey),
    },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      type: "credential",
      provider: "credential",
      providerAccountId: user.id,
      password,
    },
  });
  return { userId: user.id, secret };
};

/**
 * Sends `requests` while the user's `TwoFactor` row is held `FOR UPDATE`, and lets them go only once both
 * are queued on it. The first write either makes to that row spends the code (the step claim, or the
 * backup-code compare-and-swap), so both have passed every check before either can spend it: which one
 * wins is decided by the conditional write, never by one request finishing before the other starts.
 */
const atTheSpendTogether = async (userId: string, requests: () => Promise<Response>[]) => {
  let sent: Promise<Response[]> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "TwoFactor" WHERE "userId" = ${userId} FOR UPDATE`;
      sent = Promise.all(requests());
      await waitForBlockOn(tx, { waiters: 2 });
    },
    { timeout: 15_000 }
  );
  if (!sent) throw new Error("the requests were not sent");
  return sent;
};

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reused authenticator codes (ENG-7599)", () => {
  test("a code accepted at one sign-in challenge is refused at the next, and counts toward the lockout", async () => {
    const userId = await createUser("cross@example.com");
    const secret = await enrol("cross@example.com");
    advanceSteps(1);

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
    await createUser("older@example.com");
    const secret = await enrol("older@example.com");
    // Enrolment claimed the step it confirmed on; two steps on, the one before now was never used.
    advanceSteps(2);
    const previous = codeAt(secret, -1);

    expect((await verifyTotp(await challenge("older@example.com"), codeAt(secret))).status).toBe(200);
    expect((await verifyTotp(await challenge("older@example.com"), previous)).status).toBe(401);
  });

  test("of two concurrent challenges with the same code, exactly one signs in", async () => {
    const userId = await createUser("race@example.com");
    const secret = await enrol("race@example.com");
    advanceSteps(1);
    const [first, second] = [await challenge("race@example.com"), await challenge("race@example.com")];

    const results = await atTheSpendTogether(userId, () => [
      verifyTotp(first, codeAt(secret)),
      verifyTotp(second, codeAt(secret)),
    ]);

    expect(results.map((res) => res.status).sort()).toEqual([200, 401]);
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
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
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
    await createUser("stepup@example.com");
    const secret = await enrol("stepup@example.com");
    advanceSteps(1);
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
    await createUser("parity@example.com");
    const secret = await enrol("parity@example.com");
    advanceSteps(5);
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
      if (!accepted) {
        const { code: errorCode } = (await res.json()) as { code?: string };
        expect({ offset, status: res.status, errorCode }).toEqual({
          offset,
          status: 401,
          errorCode: "INVALID_CODE",
        });
      }
      expect({ offset, found }).toEqual({ offset, found: primitive });
      expect({ offset, primitive }).toEqual({ offset, primitive: accepted });
    }
  });
});

// Same length and encoding as the configured key (32 Latin-1 characters or 64 hex), every character changed.
const WRONG_KEY = ENCRYPTION_KEY.replaceAll(/./g, (char) => (char === "0" ? "1" : "0"));

describe("a locked account, end to end (ENG-7599)", () => {
  // Better Auth answers the same way on its own; what this hook adds (refusing before it claims a step, so
  // a lock that runs out mid-request can't charge a valid code) is pinned by the unit test.
  test("is answered with the lock error without checking the code, and a valid code works once the lock runs out", async () => {
    const userId = await createUser("locked@example.com");
    const secret = await enrol("locked@example.com");
    advanceSteps(1);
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

describe("unreadable setups", () => {
  test("a row the auth secret can't decrypt gets the coded error, audited, without counting an attempt", async () => {
    const userId = await createUser("unreadable@example.com");
    const secret = await enrol("unreadable@example.com");
    await prisma.twoFactor.update({
      where: { userId },
      data: { secret: await betterAuthEncrypt({ key: "a-different-auth-secret-".repeat(2), data: "x" }) },
    });
    advanceSteps(1);

    const res = await verifyTotpOverHttp(await challenge("unreadable@example.com"), codeAt(secret));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await failedCount(userId)).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({ newObject: expect.objectContaining({ failureReason: "unreadable" }) }),
    ]);
  });

  test("backup codes the auth secret can't decrypt get the same coded error, without counting an attempt", async () => {
    const userId = await createUser("unreadable-codes@example.com");
    await enrol("unreadable-codes@example.com");
    await prisma.twoFactor.update({
      where: { userId },
      data: {
        backupCodes: await betterAuthEncrypt({ key: "a-different-auth-secret-".repeat(2), data: "[]" }),
      },
    });

    const res = await verifyBackupCodeOverHttp(
      await challenge("unreadable-codes@example.com"),
      "abcd-ef01-2345-6789"
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await failedCount(userId)).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({
        newObject: expect.objectContaining({ failureReason: "unreadable", verifiedWith: "backupCode" }),
      }),
    ]);
  });

  test("old columns that don't decrypt with ENCRYPTION_KEY get the coded error, and no row is written", async () => {
    const { userId, secret } = await createLegacyUser("wrong-key@example.com", WRONG_KEY);

    const res = await verifyTotpOverHttp(await challenge("wrong-key@example.com"), codeAt(secret));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("a backup code against old columns that don't decrypt gets the same coded error, audited", async () => {
    const { userId } = await createLegacyUser("wrong-key-backup@example.com", WRONG_KEY);

    const res = await verifyBackupCodeOverHttp(await challenge("wrong-key-backup@example.com"), "aaaaabbbbb");

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
    expect(twoFactorAudits()).toEqual([
      expect.objectContaining({
        newObject: expect.objectContaining({
          authMethod: "backup_code",
          failureReason: "unreadable",
          verifiedWith: "backupCode",
        }),
      }),
    ]);
  });
});

describe("a turn-on left on over a pending setup (ENG-7727)", () => {
  /** What a confirmation that failed after Better Auth set the flag, and whose undo failed too, leaves. */
  const stuckUser = async (email: string) => {
    const userId = await createUser(email);
    const secret = await enrol(email);
    await prisma.twoFactor.update({ where: { userId }, data: { verified: false } });
    return { userId, secret };
  };

  const signIn = (email: string, password = PASSWORD) =>
    auth.api.signInEmail({ body: { email, password }, asResponse: true });

  test("the password sign-in turns it back off and signs in; the last code can't confirm it again", async () => {
    const { userId, secret } = await stuckUser("stuck@example.com");

    const res = await signIn("stuck@example.com");

    expect(res.status).toBe(200);
    expect(await res.clone().json()).not.toHaveProperty("twoFactorRedirect");
    expect(await prisma.session.count({ where: { userId } })).toBe(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { twoFactor: true } });
    expect(user.twoFactorEnabled).toBe(false);
    expect(user.twoFactor?.verified).toBe(false);

    // The pending setup and the step its last code claimed are kept: that code is refused, the next confirms.
    const cookie = cookiesOf(res);
    const replayed = await auth.api.verifyTOTP({
      body: { code: codeAt(secret) },
      headers: { cookie },
      asResponse: true,
    });
    expect(replayed.status).toBe(401);
    advanceSteps(1);
    const next = await auth.api.verifyTOTP({
      body: { code: codeAt(secret) },
      headers: { cookie },
      asResponse: true,
    });
    expect(next.status).toBe(200);
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).verified).toBe(true);
  });

  test("a wrong password changes nothing", async () => {
    const { userId } = await stuckUser("stuck-wrong@example.com");

    const res = await signIn("stuck-wrong@example.com", `${PASSWORD}x`);

    expect(res.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
  });

  test("a verified setup is still challenged", async () => {
    const userId = await createUser("verified@example.com");
    await enrol("verified@example.com");

    await challenge("verified@example.com");

    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
  });

  test("a setup from before 6.3 is still challenged, with or without a pending row beside it", async () => {
    const { userId } = await createLegacyUser("legacy-stuck@example.com", ENCRYPTION_KEY);
    await challenge("legacy-stuck@example.com");

    await prisma.twoFactor.create({
      data: { userId, secret: "pending", backupCodes: "pending", verified: false },
    });
    await challenge("legacy-stuck@example.com");

    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
  });
});

describe("the fallback copy of an old setup", () => {
  test("an authenticator code from before 6.3 signs in, and the setup is copied once", async () => {
    const { userId, secret } = await createLegacyUser("legacy-totp@example.com");

    const res = await verifyTotp(await challenge("legacy-totp@example.com"), codeAt(secret));

    expect(res.status).toBe(200);
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);
  });

  test("an old backup code signs in however it is typed, and works only once", async () => {
    const { userId } = await createLegacyUser("legacy-backup@example.com");

    const first = await verifyBackupCode(await challenge("legacy-backup@example.com"), " AAAAA bbbbb ");
    expect(first.status).toBe(200);
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);

    const again = await verifyBackupCode(await challenge("legacy-backup@example.com"), "aaaaa-bbbbb");
    expect(again.status).toBe(401);
  });

  test("refuses a legacy secret the 6.3 migration refuses (a byte above 0x7F): coded error, no row", async () => {
    // otplib-era secrets are 20 bytes, every byte <= 0x7F; this one sets the high bit of the first byte.
    const highBit = base32.encode(
      Uint8Array.from({ length: 20 }, (_, i) => (i === 0 ? 0xc1 : 0x41)),
      {
        padding: false,
      }
    );
    const { userId } = await createLegacyUser("high-bit@example.com", ENCRYPTION_KEY, highBit);

    const res = await verifyTotpOverHttp(await challenge("high-bit@example.com"), codeAt(highBit));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: TWO_FACTOR_UNREADABLE_CODE });
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("waits for an open transaction that turns 2FA off, then writes nothing (as the migration does)", async () => {
    vi.useRealTimers(); // the lock wait polls on the real clock
    const { userId } = await createLegacyUser("recovering@example.com");
    const before = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
    });
    const { secretConfig } = await auth.$context;
    let copy: Promise<void> | undefined;

    // SSO recovery's strip turns 2FA off in an interactive transaction and commits only later.
    await prisma.$transaction(
      async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
        });
        copy = copyUserLegacyTwoFactor(before, secretConfig);
        await waitForBlockOn(tx);
      },
      { timeout: 15_000 }
    );

    await copy;
    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });

  test("never rebuilds an existing row: a backup code spent at sign-in stays spent", async () => {
    const { userId } = await createLegacyUser("spent@example.com");
    expect((await verifyBackupCode(await challenge("spent@example.com"), "aaaaabbbbb")).status).toBe(200);
    const before = await prisma.twoFactor.findUniqueOrThrow({ where: { userId } });

    // The old column still lists the spent code; the copy must not bring it back.
    const res = await verifyBackupCode(await challenge("spent@example.com"), "aaaaabbbbb");

    expect(res.status).toBe(401);
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).id).toBe(before.id);
  });

  // The hook only calls the copy for a user it read without a row, so the tests below call it directly: a
  // row can still appear, or the old columns change, between that read and the insert.
  const readLegacyColumns = (userId: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
    });

  test("never overwrites a row that appeared after the user was read", async () => {
    const { userId } = await createLegacyUser("raced@example.com");
    const read = await readLegacyColumns(userId);
    const existing = await prisma.twoFactor.create({
      data: { userId, secret: "row-secret", backupCodes: "row-codes", verified: true },
    });

    await copyUserLegacyTwoFactor(read, (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).toMatchObject({
      id: existing.id,
      secret: "row-secret",
      backupCodes: "row-codes",
    });
  });

  test("copies a setup whose backup codes column is null", async () => {
    const { userId } = await createLegacyUser("no-codes@example.com");
    await prisma.user.update({ where: { id: userId }, data: { backupCodes: null } });

    await copyUserLegacyTwoFactor(await readLegacyColumns(userId), (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(1);
  });

  test.each([
    ["the secret was replaced", { twoFactorSecret: symmetricEncrypt(generateTotpSecret(), ENCRYPTION_KEY) }],
    [
      "the backup codes were replaced",
      { backupCodes: symmetricEncrypt(JSON.stringify(["eeeeefffff"]), ENCRYPTION_KEY) },
    ],
    ["the backup codes were cleared", { backupCodes: null }],
  ])("writes nothing when %s after the user was read", async (_, change) => {
    const { userId } = await createLegacyUser("changed@example.com");
    const read = await readLegacyColumns(userId);
    await prisma.user.update({ where: { id: userId }, data: change });

    await copyUserLegacyTwoFactor(read, (await auth.$context).secretConfig);

    expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
  });
});
