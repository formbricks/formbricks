import { NextRequest, after } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { getUserByEmail } from "@/modules/auth/lib/user";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { POST } from "../route";

vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyIPRateLimit: vi.fn(), applyRateLimit: vi.fn() }));
vi.mock("@/modules/auth/lib/user", () => ({ getUserByEmail: vi.fn() }));
vi.mock("@/modules/email", () => ({ sendVerificationEmail: vi.fn() }));
// Email verification resends go through Better Auth's native endpoint (ENG-1054).
vi.mock("@/modules/auth/lib/auth", () => ({ auth: { api: { sendVerificationEmail: vi.fn() } } }));

const cookieMocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

// `after()` work (the per-account budget and the send) is deferred: the tests that expect a delivery run
// the queued callbacks, and the ones that expect silence never do.
const afterTasks = vi.hoisted(() => [] as (() => Promise<unknown>)[]);
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: vi.fn((task: () => unknown) => {
      afterTasks.push(task as () => Promise<unknown>);
    }),
  };
});

export const flushAfter = async () => {
  while (afterTasks.length > 0) await afterTasks.shift()?.();
};

vi.mock("next/headers", () => ({
  headers: vi.fn(() => Promise.resolve(new Headers())),
  cookies: vi.fn(() => Promise.resolve(cookieMocks)),
}));

// The intent-cookie refresh (ENG-2562): classify/mint are unit-tested in signup-intent.test.ts; here
// only the route's decision — refresh iff the browser already proves this user — is under test.
const signupIntentMocks = vi.hoisted(() => ({
  classifySignupIntent: vi.fn(),
  createDecoySignupIntentToken: vi.fn(),
  createSignupIntentToken: vi.fn(),
}));

const recoveryIntentMocks = vi.hoisted(() => ({
  readSsoRecoveryIntent: vi.fn(),
  refreshSsoRecoveryIntent: vi.fn(),
  getSsoRecoveryPairedTtlSeconds: vi.fn(() => 60 * 15),
}));

vi.mock("@/modules/auth/lib/signup-intent", () => ({
  SIGNUP_INTENT_COOKIE_NAME: "formbricks.signup_intent",
  SIGNUP_INTENT_COOKIE_OPTIONS: { httpOnly: true, secure: false, path: "/", sameSite: "lax", maxAge: 3600 },
  classifySignupIntent: signupIntentMocks.classifySignupIntent,
  createDecoySignupIntentToken: signupIntentMocks.createDecoySignupIntentToken,
  createSignupIntentToken: signupIntentMocks.createSignupIntentToken,
}));

vi.mock("@/modules/ee/sso/lib/recovery-intent", () => ({
  readSsoRecoveryIntent: recoveryIntentMocks.readSsoRecoveryIntent,
  refreshSsoRecoveryIntent: recoveryIntentMocks.refreshSsoRecoveryIntent,
  getSsoRecoveryPairedTtlSeconds: recoveryIntentMocks.getSsoRecoveryPairedTtlSeconds,
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  WEBAPP_URL: "http://localhost:3000",
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("server-only", () => ({}));

export const validInput = { email: "test@example.com" };
export const mockUser = { id: "user123", email: "test@example.com", locale: "en-US", emailVerified: false };

export const resend = (
  body: unknown = validInput,
  extraHeaders: Record<string, string> = SAME_ORIGIN_HEADERS
) =>
  POST(
    new NextRequest("http://localhost/api/internal/verification-emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    {}
  );

beforeEach(() => {
  vi.resetAllMocks();
  afterTasks.length = 0;
  vi.mocked(after).mockImplementation(((task: () => unknown) => {
    afterTasks.push(task as () => Promise<unknown>);
  }) as never);
  vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  vi.mocked(queueAuditEvent).mockResolvedValue(undefined);
  vi.mocked(getUserByEmail).mockResolvedValue(mockUser as never);
  // Default: no stored intent, so a client-supplied recovery callback proves nothing on its own.
  recoveryIntentMocks.readSsoRecoveryIntent.mockResolvedValue(null);
  recoveryIntentMocks.getSsoRecoveryPairedTtlSeconds.mockReturnValue(60 * 15);
  cookieMocks.get.mockReturnValue(undefined);
  signupIntentMocks.classifySignupIntent.mockReturnValue("absent");
  signupIntentMocks.createDecoySignupIntentToken.mockReturnValue("fresh-decoy-token");
  signupIntentMocks.createSignupIntentToken.mockReturnValue("fresh-intent-token");
});

export { cookieMocks, recoveryIntentMocks, signupIntentMocks };
