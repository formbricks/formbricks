/**
 * Shared setup for the verify-hook unit tests: Better Auth's session and decrypt, the legacy copy, the
 * step claim and the attempt log mocked (imported first, so the mocks are in place before the hooks load),
 * a stored setup and a hook context for a sign-in challenge or a session.
 */
import { prisma } from "@/lib/__mocks__/database";
import { createOTP } from "@better-auth/utils/otp";
import { getAuthoritativeSessionFromCtx } from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";
import { vi } from "vitest";
import { twoFactorVerifyBeforeHandler } from "../better-auth-two-factor-verify";
import { TOTP_OPTIONS, claimTotpStep } from "../totp-step";
import { shouldLogAuthFailure } from "../utils";

vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getAuthoritativeSessionFromCtx: vi.fn(),
}));
vi.mock("better-auth/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/crypto")>()),
  symmetricDecrypt: vi.fn(),
}));
vi.mock("../legacy-two-factor-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../legacy-two-factor-copy")>()),
  copyUserLegacyTwoFactor: vi.fn(),
}));
vi.mock("../totp-step", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../totp-step")>()),
  claimTotpStep: vi.fn(),
}));
vi.mock("../utils", () => ({ logTwoFactorAttempt: vi.fn(), shouldLogAuthFailure: vi.fn() }));

export type THookContext = Parameters<typeof twoFactorVerifyBeforeHandler>[0];

export const SECRET = "y".repeat(20);
export const currentCode = () => createOTP(SECRET, TOTP_OPTIONS).totp();

export const twoFactorRow = {
  id: "tf_1",
  secret: "encrypted",
  backupCodes: "encrypted-codes",
  verified: true,
  lockedUntil: null as Date | null,
};
/** The row's secret decrypts to `SECRET`, its backup codes to one stored code. */
export const decryptStored = ({ data }: { data: unknown }) =>
  Promise.resolve(data === "encrypted-codes" ? JSON.stringify(["abcde-12345"]) : SECRET);

export const userRow = (overrides: Record<string, unknown> = {}) => ({
  id: "user_1",
  email: "ada@example.com",
  twoFactorEnabled: true,
  twoFactorSecret: null,
  backupCodes: null,
  twoFactor: twoFactorRow,
  ...overrides,
});

/**
 * A hook context for a sign-in challenge (`two_factor` cookie) unless `session` is passed, with
 * `attemptsUsed` codes already spent on the challenge (`null`: no counter).
 */
export const hookContext = (
  path: string,
  body: Record<string, unknown>,
  challengeUserId: string | null = "user_1",
  attemptsUsed: number | string | null = 0
) => {
  const context = {
    secret: "cookie-secret",
    secretConfig: "auth-secret",
    createAuthCookie: (name: string) => ({ name: `prefix.${name}` }),
    internalAdapter: {
      findVerificationValue: vi.fn((identifier: string) => {
        const expiresAt = new Date(Date.now() + 60_000);
        if (identifier.startsWith("2fa-attempts-")) {
          return Promise.resolve(attemptsUsed === null ? null : { value: `${attemptsUsed}`, expiresAt });
        }
        return Promise.resolve(challengeUserId ? { value: challengeUserId, expiresAt } : null);
      }),
    },
    returned: undefined as unknown,
  };
  return {
    path,
    body,
    context,
    getSignedCookie: vi.fn(() => Promise.resolve(challengeUserId ? "2fa-identifier" : null)),
  } as unknown as THookContext & { context: typeof context };
};

export const withSession = () =>
  vi
    .mocked(getAuthoritativeSessionFromCtx)
    .mockResolvedValue({ user: { id: "user_1" }, session: { id: "s" } } as never);

/** What every hook test starts from: no session, the stored row readable, every step claimable. */
export const stubHookDefaults = () => {
  vi.mocked(getAuthoritativeSessionFromCtx).mockResolvedValue(null);
  vi.mocked(symmetricDecrypt).mockImplementation(decryptStored);
  vi.mocked(claimTotpStep).mockResolvedValue("claimed");
  vi.mocked(shouldLogAuthFailure).mockResolvedValue(true);
  prisma.user.findUnique.mockResolvedValue(userRow() as never);
};
