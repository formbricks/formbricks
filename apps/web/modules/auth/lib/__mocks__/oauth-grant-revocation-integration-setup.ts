import { beforeEach } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import {
  createUser,
  grant as grantScopes,
  registerClient,
  signIn as signInAs,
} from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "../oauth-urls";

/**
 * ENG-2499 and ENG-3529 against the real Better Auth instance and a real Postgres: revoking an app on
 * Authorized Apps must end its access, not only delete the consent row, and narrowing an app's consent
 * must end every token that reaches past it.
 *
 * Every token here is minted by the provider through the real authorize → consent → token flow, never
 * seeded, because the refresh hook finds the presented token by restating the provider's storage hash.
 * A seeded token would be hashed by the code under test and prove nothing. The "refresh keeps working"
 * test is what fails if a provider upgrade changes that format: the hook fails closed.
 */
const EMAIL = "oauth-revoke@example.com";
const PASSWORD = "Correct-Horse1";
export const SCOPE = ["surveys:read", "responses:read", "offline_access"].join(" ");

export const signIn = () => signInAs(EMAIL, PASSWORD);
export const registerRevokeClient = () => registerClient("ENG-2499 revoke test");
export const grant = (
  cookie: string,
  clientId: string,
  { scope = SCOPE, prompt }: { scope?: string; prompt?: "consent" } = {}
) => grantScopes(cookie, clientId, scope, { prompt });

export const consentOf = (userId: string, clientId: string) =>
  prisma.oauthConsent.findFirstOrThrow({ where: { userId, clientId }, select: { id: true, scopes: true } });

/** Refresh and access tokens that still work: not revoked and not expired. */
export const liveTokens = async (userId: string, clientId: string): Promise<number> => {
  const where = { userId, clientId, revoked: null, expiresAt: { gt: new Date() } };
  const [refreshTokens, accessTokens] = await Promise.all([
    prisma.oauthRefreshToken.count({ where }),
    prisma.oauthAccessToken.count({ where }),
  ]);
  return refreshTokens + accessTokens;
};

/**
 * Resolves once a statement is blocked on a lock the transaction `tx` holds, i.e. the refresh has issued
 * its tokens and its read of the consent is waiting on the uncommitted consent write. Scoped to `tx`'s
 * own backend through `pg_blocking_pids`, so no other session's lock wait counts, and fails if it never
 * happens, so the race tests can't pass by the refresh simply running after the commit.
 */
export const waitForRefreshToBlockOn = async (tx: Prisma.TransactionClient): Promise<void> => {
  const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS "pid"`;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS "waiting" FROM pg_stat_activity
      WHERE ${pid}::int = ANY(pg_blocking_pids("pid"))`;
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the refresh never blocked on the consent row lock");
};

beforeEach(async () => {
  await resetDb();
  // Instance-level, so resetDb clears it and only the first test gets the boot-time seed. That seed runs
  // in the background and can land at any point here, so the insert has to be atomic: `upsert` reads
  // then inserts and loses the race, `skipDuplicates` is a single INSERT … ON CONFLICT DO NOTHING.
  await prisma.oauthResource.createMany({
    data: [{ identifier: getMcpResourceUrl(), name: "Formbricks MCP", allowedScopes: [...MCP_OAUTH_SCOPES] }],
    skipDuplicates: true,
  });
  await createUser(EMAIL, PASSWORD, "Revoker");
});
