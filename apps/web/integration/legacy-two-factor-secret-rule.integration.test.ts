import { afterEach, expect, test, vi } from "vitest";
import { resolveBetterAuthSecret } from "../../../packages/database/migration/20261130130000_copy_legacy_two_factor/crypto";

/**
 * ENG-1825: the 6.3 legacy 2FA copy can't import `apps/web`, so it copies the rule that picks Better Auth's
 * secret (`AUTH_SECRET` in `lib/constants.ts`). This keeps the copies equal for every way an instance can set
 * the two variables. Its own file, because re-importing `lib/constants` resets the module registry.
 */
const BETTER = "better-auth-secret-0123456789abcdefghij";
const NEXTAUTH = "nextauth-secret-0123456789abcdefghijklm";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test.each([
  { BETTER_AUTH_SECRET: BETTER, NEXTAUTH_SECRET: undefined },
  { BETTER_AUTH_SECRET: undefined, NEXTAUTH_SECRET: NEXTAUTH },
  { BETTER_AUTH_SECRET: "   ", NEXTAUTH_SECRET: NEXTAUTH },
  { BETTER_AUTH_SECRET: BETTER, NEXTAUTH_SECRET: NEXTAUTH },
  // Selected, never trimmed: trimming would re-key the instance.
  { BETTER_AUTH_SECRET: `  ${BETTER}  `, NEXTAUTH_SECRET: NEXTAUTH },
])("the copied secret rule picks the app's AUTH_SECRET for %o", async (secrets) => {
  for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value);
  vi.resetModules();
  const { AUTH_SECRET } = await import("@/lib/constants");

  expect(AUTH_SECRET).toBeDefined();
  expect(resolveBetterAuthSecret(process.env)).toBe(AUTH_SECRET);
});
