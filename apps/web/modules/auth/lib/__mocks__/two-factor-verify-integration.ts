import { generateSync } from "otplib";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { allSettledOrThrow, startWhileLocked } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { hashSecret, symmetricEncrypt } from "@/lib/crypto";
import { generateTotpSecret } from "@/modules/auth/lib/__fixtures__/totp-secret";
import { auth } from "@/modules/auth/lib/auth";
import { TOTP_WINDOW } from "@/modules/auth/lib/totp-step";
import * as auditHandler from "@/modules/ee/audit-logs/lib/handler";
import { runWithSsoRequestContext } from "@/modules/ee/sso/lib/sso-request-context";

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
export const PASSWORD = "Verify-Hooks-Passw0rd!";
/** The integration harness's app origin, as in native-endpoints.integration.test.ts. */
export const ORIGIN = "http://localhost:3000";
export const PERIOD_MS = 30_000;
export const T0 = Math.ceil(Date.parse("2026-12-01T00:00:00Z") / PERIOD_MS) * PERIOD_MS + 5_000;

export const cookiesOf = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/** The code for `stepsFromNow` steps away from the pinned clock. */
export const codeAt = (secret: string, stepsFromNow = 0): string =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + 30 * stepsFromNow });

export const advanceSteps = (steps: number) => vi.setSystemTime(Date.now() + steps * PERIOD_MS);

const currentStep = () => Math.floor(Date.now() / PERIOD_MS);

/** The step the step finder takes `code` for now: the latest in the window whose code it is (`findTotpStep`). */
const stepOf = (secret: string, code: string): number | null => {
  let matched: number | null = null;
  for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset++) {
    if (codeAt(secret, offset) === code) matched = currentStep() + offset;
  }
  return matched;
};

/**
 * Moves the clock on until this step's code claims a step after the last one accepted, and with `previousToo`,
 * until the step before it is unclaimed too and its code is its own. A random secret can give neighbouring steps
 * the same digits, and the finder then takes the later one: enrolment may have claimed the step after its own.
 */
export const advanceToFreshStep = async (
  userId: string,
  secret: string,
  { previousToo = false }: { previousToo?: boolean } = {}
): Promise<void> => {
  const { lastAcceptedStep } = await prisma.twoFactor.findUniqueOrThrow({
    where: { userId },
    select: { lastAcceptedStep: true },
  });
  const claimed = lastAcceptedStep ?? Number.NEGATIVE_INFINITY;
  for (;;) {
    advanceSteps(1);
    const fresh = (stepOf(secret, codeAt(secret)) ?? claimed) > claimed;
    const previous = currentStep() - 1;
    const previousFresh =
      !previousToo || (previous > claimed && stepOf(secret, codeAt(secret, -1)) === previous);
    if (fresh && previousFresh) return;
  }
};

export const createUser = async (email: string): Promise<string> => {
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Verify" }, asResponse: true });
  return (await prisma.user.update({ where: { email }, data: { emailVerified: true } })).id;
};

/** Enrols TOTP through Better Auth (claiming the current step) and returns the base32 secret. */
export const enrol = async (email: string): Promise<string> => {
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
export const challenge = async (email: string): Promise<string> => {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(await res.clone().json()).toMatchObject({ twoFactorRedirect: true });
  return cookiesOf(res);
};

export const verifyTotp = (cookie: string, code: string) =>
  auth.api.verifyTOTP({ body: { code }, headers: { cookie }, asResponse: true });

/**
 * The same verify over HTTP, the way the login form sends it. A before hook that throws escapes
 * `auth.api.*` as an `APIError`; only the router turns it into the response the browser reads.
 */
export const verifyOverHttp =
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
export const verifyTotpOverHttp = verifyOverHttp("verify-totp");
export const verifyBackupCodeOverHttp = verifyOverHttp("verify-backup-code");

export const verifyBackupCode = (cookie: string, code: string) =>
  auth.api.verifyBackupCode({ body: { code }, headers: { cookie }, asResponse: true });

export const failedCount = async (userId: string) =>
  (await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })).failedVerificationCount;

export const twoFactorAudits = () =>
  vi
    .mocked(auditHandler.queueAuditEventBackground)
    .mock.calls.map(([event]) => event)
    .filter((event) => event.action === "twoFactorAttempted");

/** A 2FA user from before 6.3: the old columns only, no `TwoFactor` row. */
export const createLegacyUser = async (
  email: string,
  encryptionKey = ENCRYPTION_KEY,
  secret = generateTotpSecret()
) => {
  // Cost 4, like `seedOwner`: these tests are about the second factor, and bcrypt at the default
  // cost of 12 takes a few hundred milliseconds for this hash and again for every sign-in that checks it.
  const password = await hashSecret(PASSWORD, 4);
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
export const atTheSpendTogether = (userId: string, requests: () => Promise<Response>[]) =>
  startWhileLocked(
    (tx) => tx.$queryRaw`SELECT 1 FROM "TwoFactor" WHERE "userId" = ${userId} FOR UPDATE`,
    () => allSettledOrThrow(requests()),
    { waiters: 2 }
  );

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});
