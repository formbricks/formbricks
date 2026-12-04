/**
 * Shared setup for the `sso-recovery` unit tests: the mocks every case needs (imported first, so they are in
 * place before the module under test loads), a transaction stub that records whether it committed, and the
 * fixtures a happy-path completion starts from. Each test file imports this before `../sso-recovery`.
 */
// The shared deep Prisma mock (`vi.mock("@formbricks/database")`, reset before each test); the transaction
// stub below is set after that reset.
import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { flushAfter } from "@/integration/after";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { buildVerificationRequestedPath } from "@/modules/auth/lib/verification-links";
import { createSsoRecoveryProof } from "../recovery-proof";
import { completeSsoRecovery } from "../sso-recovery";

const mocks = vi.hoisted(() => ({
  createEmailToken: vi.fn(),
  createSsoRecoveryIntent: vi.fn(),
  readSsoRecoveryIntent: vi.fn(),
  consumeSsoRecoveryIntent: vi.fn(),
  claimSsoRecoveryIntent: vi.fn(),
  releaseClaim: vi.fn(),
  queueAuditEventBackground: vi.fn(),
}));

export { mocks };

// `after()` throws outside a request; queued here and run by `flushAfter()`, at the latest when the test ends,
// so no test's work runs in the next one.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
afterEach(flushAfter);

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    WEBAPP_URL: "http://localhost:3000",
    AUTH_SECRET: "test-auth-secret",
  };
});

vi.mock("@/lib/jwt", () => ({
  createEmailToken: mocks.createEmailToken,
}));

// The SpiceDB side of the API key sweep. `runPostCommitProjection` itself is left real: it is the
// boundary that swallows a projection failure, and a test that mocked it would prove nothing about it.
vi.mock("@/lib/authzed/api-key", () => ({
  reconcileApiKeyRelationships: vi.fn(),
}));

vi.mock("../recovery-intent", () => ({
  createSsoRecoveryIntent: mocks.createSsoRecoveryIntent,
  readSsoRecoveryIntent: mocks.readSsoRecoveryIntent,
  consumeSsoRecoveryIntent: mocks.consumeSsoRecoveryIntent,
  claimSsoRecoveryIntent: mocks.claimSsoRecoveryIntent,
}));

// Ending the user's OAuth grants marks their pending sign-in codes in Redis, which the unit run has none of.
vi.mock("@/modules/auth/lib/oauth-revocation-marker", () => ({ markOAuthRevocation: vi.fn() }));
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  revokeUserSessionsExcept: vi.fn(),
}));

vi.mock("@/modules/auth/lib/sign-in-tracking", () => ({
  finalizeSuccessfulSignIn: vi.fn(),
}));

vi.mock("@/modules/auth/lib/verification-links", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/auth/lib/verification-links")>();
  return {
    ...actual,
    buildVerificationRequestedPath: vi.fn(),
  };
});

vi.mock("@/modules/email", () => ({ sendVerificationEmail: vi.fn() }));

vi.mock("@/modules/email/lib/account-security-emails", () => ({
  sendSsoIdentityLinkedEmail: vi.fn(),
  sendSsoRecoveryFactorsRemovedEmail: vi.fn(),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventBackground: mocks.queueAuditEventBackground,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    withContext: vi.fn(() => ({
      error: vi.fn(),
      info: vi.fn(),
    })),
  },
}));

vi.mock("../account-linking", () => ({
  LINKED_SSO_LOOKUP_SELECT: {
    id: true,
    email: true,
    locale: true,
    emailVerified: true,
    isActive: true,
    identityProvider: true,
    identityProviderAccountId: true,
    twoFactorEnabled: true,
  },
  syncSsoIdentityForUser: vi.fn(),
}));

/**
 * Completion from the browser that opened the emailed link, i.e. carrying a valid proof cookie for the
 * intent's user (ENG-7310). Most cases are about what happens past that gate, so they go through here;
 * the gate itself is tested against `completeSsoRecovery` directly.
 */
export const completeWithValidProof = (args: Parameters<typeof completeSsoRecovery>[0]) =>
  completeSsoRecovery({ recoveryProof: createSsoRecoveryProof("user_1", args.stateId), ...args });

/** The address the linking transaction finds on the user row it locks. */
export const lockedUserEmail = { value: "john.doe@example.com" };
/** Set to make the locked row disagree with the guards' read of `emailVerified`. */
export const lockedEmailVerified: { value: boolean | undefined } = { value: undefined };

/**
 * Whether the transaction stub has committed, and whether the intent was consumed after that commit.
 * Reset before each test.
 */
export const commitTracking: { transactionCommitted: boolean; consumedAfterCommit: boolean | null } = {
  transactionCommitted: false,
  consumedAfterCommit: null,
};

export const txUserUpdate = vi.fn();
export const txUserUpdateMany = vi.fn();
// Both legacy writes go through `user.updateMany`, so the stub answers on the FILTER rather than on
// call order: keyed positionally, reordering the two writes would silently swap what each test below
// is asserting, and a case meant to prove one factor was untouched would be reading the other's count.
export const legacyCleared = { twoFactor: 0, password: 0 };
export const txTwoFactorDeleteMany = vi.fn();
export const txAccountUpdateMany = vi.fn();
export const txOauthAccessUpdateMany = vi.fn();
export const txOauthRefreshUpdateMany = vi.fn();
export const txOauthConsentDeleteMany = vi.fn();
const txApiKeyFindMany = vi.fn();
export const txApiKeyDeleteMany = vi.fn();
/** The identity's account row before the link: none by default, so the completion adds it. */
export const txAccountFindUnique = vi.fn(async (): Promise<{ userId: string } | null> => null);
// Both new stores belong in the stub: post-ENG-1054 the password lives on `Account` and the 2FA secret
// in `TwoFactor`, so a strip that only touched `user` is exactly the bug ENG-2557 fixed.
export const tx = {
  // The consent rows are locked in id order before they are deleted; the user row is locked to re-check
  // its address before the link.
  // The locked row answers with the user the guards read, unless a test changes it under the lock.
  $queryRaw: async (strings: TemplateStringsArray) => {
    if (!strings.join("").includes('FROM "User"')) return [];
    const read = (await vi.mocked(prisma.user.findUnique).mock.results.at(-1)?.value) as
      | { emailVerified: boolean }
      | null
      | undefined;
    return [
      {
        email: lockedUserEmail.value,
        emailVerified: lockedEmailVerified.value ?? read?.emailVerified ?? false,
      },
    ];
  },
  user: {
    update: txUserUpdate,
    updateMany: txUserUpdateMany,
  },
  twoFactor: {
    deleteMany: txTwoFactorDeleteMany,
  },
  account: {
    findUnique: txAccountFindUnique,
    updateMany: txAccountUpdateMany,
  },
  oauthAccessToken: {
    updateMany: txOauthAccessUpdateMany,
  },
  oauthRefreshToken: {
    updateMany: txOauthRefreshUpdateMany,
  },
  oauthConsent: {
    deleteMany: txOauthConsentDeleteMany,
  },
  // The squatter's MCP grants go with its consents (ENG-7149); it held none here.
  mcpGrant: {
    findMany: vi.fn(async () => []),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
  apiKey: {
    findMany: txApiKeyFindMany,
    deleteMany: txApiKeyDeleteMany,
  },
};

/** The squatter minted keys: the ENG-2634 starting state, opted into per test. */
export const withApiKeys = (ids: string[]) => {
  txApiKeyFindMany.mockResolvedValue(ids.map((id) => ({ id })));
  txApiKeyDeleteMany.mockResolvedValue({ count: ids.length });
};

beforeEach(() => {
  vi.clearAllMocks();
  legacyCleared.twoFactor = 0;
  legacyCleared.password = 0; // post-cutover default: neither legacy column holds anything
  txUserUpdateMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    "password" in where ? { count: legacyCleared.password } : { count: legacyCleared.twoFactor }
  );
  txTwoFactorDeleteMany.mockResolvedValue({ count: 1 });
  txAccountUpdateMany.mockResolvedValue({ count: 1 });
  txOauthAccessUpdateMany.mockResolvedValue({ count: 1 });
  txOauthRefreshUpdateMany.mockResolvedValue({ count: 2 });
  txOauthConsentDeleteMany.mockResolvedValue({ count: 1 });
  withApiKeys([]); // the common case: no keys, so nothing to reconcile or to mail about
  vi.mocked(revokeUserSessionsExcept).mockResolvedValue(2);
  // The mock carries a commit step. Without one, `consumeSsoRecoveryIntent` moved INSIDE the
  // transaction was indistinguishable from after it — and inside is wrong, because Redis is not part
  // of the transaction, so a rollback would leave the intent spent with nothing linked.
  commitTracking.transactionCommitted = false;
  commitTracking.consumedAfterCommit = null;
  vi.mocked(prisma.$transaction).mockImplementation(
    async (callback: (txClient: Prisma.TransactionClient) => Promise<unknown>) => {
      const result = await callback(tx as unknown as Prisma.TransactionClient);
      commitTracking.transactionCommitted = true;
      return result;
    }
  );
  mocks.consumeSsoRecoveryIntent.mockImplementation(async () => {
    commitTracking.consumedAfterCommit = commitTracking.transactionCommitted;
    return true;
  });
  mocks.releaseClaim.mockResolvedValue(undefined);
  mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind: "claimed", release: mocks.releaseClaim });
  lockedUserEmail.value = "john.doe@example.com";
  lockedEmailVerified.value = undefined;
  vi.mocked(buildVerificationRequestedPath).mockReturnValue(
    "/auth/verification-requested?token=email-token&purpose=sso_recovery"
  );
  mocks.createEmailToken.mockReturnValue("email-token");
  mocks.createSsoRecoveryIntent.mockResolvedValue("state-id");
  mocks.readSsoRecoveryIntent.mockResolvedValue({
    userId: "user_1",
    email: "john.doe@example.com",
    provider: "google",
    providerAccountId: "provider-account-1",
    callbackUrl: "http://localhost:3000/environments/env_1",
    createdAt: Date.now(),
  });
});
