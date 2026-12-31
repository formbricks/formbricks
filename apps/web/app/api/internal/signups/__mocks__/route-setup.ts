import { cookies, headers } from "next/headers";
import { NextRequest } from "next/server";
import { afterEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { flushAfter } from "@/integration/after";
import { getIsFreshInstance, markInstanceSetupCompleted } from "@/lib/instance/service";
import { createEmailToken, verifyInviteToken } from "@/lib/jwt";
import { getUserByEmail } from "@/lib/user/service";
import { auth } from "@/modules/auth/lib/auth";
import { isPasswordCompromisedError } from "@/modules/auth/lib/better-auth-hibp";
import { acceptInviteInTransaction, getInvite, resolveInviteMatch } from "@/modules/auth/signup/lib/invite";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { queueAuditEvent, queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { POST } from "../route";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));

// `after()` needs a Next request scope. Queued until `flushAfter()`, so a test can tell work done before
// the response from work scheduled after it — the property ENG-7094 rests on.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

export const requestHeaders = new Headers({ "x-formbricks-client-ip": "203.0.113.7" });

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(),
  queueAuditEventWithoutRequest: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyIPRateLimit: vi.fn(), applyRateLimit: vi.fn() }));

// Signup is Better Auth-native (ENG-1054): the credential user + verification email come from
// auth.api.signUpEmail.
vi.mock("@/modules/auth/lib/auth", () => ({ auth: { api: { signUpEmail: vi.fn() } } }));
vi.mock("@/modules/auth/lib/better-auth-hibp", () => ({ isPasswordCompromisedError: vi.fn() }));
vi.mock("@/lib/user/service", () => ({ getUserByEmail: vi.fn() }));
vi.mock("@/modules/auth/lib/user", () => ({ updateUser: vi.fn() }));
vi.mock("@/lib/jwt", () => ({ verifyInviteToken: vi.fn(), createEmailToken: vi.fn() }));
vi.mock("@/modules/auth/signup/lib/invite", () => ({
  InviteNoLongerValidError: class InviteNoLongerValidError extends Error {},
  acceptInviteInTransaction: vi.fn(),
  getInvite: vi.fn(),
  resolveInviteMatch: vi.fn(),
}));
vi.mock("@/lib/authzed/organization-membership", () => ({ reconcileOrganizationMembership: vi.fn() }));
vi.mock("@/lib/authzed/team-workspace", () => ({ reconcileTeamWorkspaceRelationships: vi.fn() }));
vi.mock("@/modules/auth/signup/lib/utils", () => ({ verifyTurnstileToken: vi.fn() }));
vi.mock("@/lib/membership/service", () => ({ createMembership: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({ createOrganization: vi.fn(), getOrganization: vi.fn() }));
vi.mock("@/lib/posthog", () => ({
  capturePostHogEvent: vi.fn(),
  groupIdentifyPostHog: vi.fn(),
  identifyPostHogPerson: vi.fn(),
  getEmailDomain: (email: string) => email.split("@")[1]?.toLowerCase() || undefined,
}));
vi.mock("@/modules/ee/billing/lib/organization-billing", () => ({
  ensureCloudStripeSetupForOrganization: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsMultiOrgEnabled: vi.fn() }));
vi.mock("@/modules/ee/mailing/lib/mailing-subscription", () => ({ subscribeUserToMailingList: vi.fn() }));
vi.mock("@/modules/email", () => ({ sendInviteAcceptedEmail: vi.fn() }));
vi.mock("@/modules/workspaces/settings/lib/workspace", () => ({ createWorkspace: vi.fn() }));
vi.mock("@/lib/instance/service", () => ({
  getIsFreshInstance: vi.fn(),
  markInstanceSetupCompleted: vi.fn(),
}));

// Getters so individual tests can flip the Cloud gate / invite kill-switch / Turnstile at runtime. The
// real signup-email-domain utility reads these through live bindings; only the constants are mocked.
const constantsOverrides = vi.hoisted(() => ({
  IS_FORMBRICKS_CLOUD: false,
  SIGNUP_DOMAIN_CHECK_ON_INVITES: false,
  SIGNUP_ENABLED: true,
  IS_TURNSTILE_CONFIGURED: false,
  TURNSTILE_SECRET_KEY: undefined as string | undefined,
  SETUP_TOKEN: undefined as string | undefined,
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  WEBAPP_URL: "http://localhost:3000",
  // Reached through the ENG-2562 sign-up intent cookie (signup-intent.ts → lib/crypto), which reads
  // both at module load. A 64-char hex key so `symmetricEncrypt` takes its normal path.
  ENCRYPTION_KEY: "0".repeat(64),
  AUTH_SECRET: "test-auth-secret",
  get IS_TURNSTILE_CONFIGURED() {
    return constantsOverrides.IS_TURNSTILE_CONFIGURED;
  },
  get TURNSTILE_SECRET_KEY() {
    return constantsOverrides.TURNSTILE_SECRET_KEY;
  },
  get IS_FORMBRICKS_CLOUD() {
    return constantsOverrides.IS_FORMBRICKS_CLOUD;
  },
  get SIGNUP_DOMAIN_CHECK_ON_INVITES() {
    return constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES;
  },
  get SIGNUP_ENABLED() {
    return constantsOverrides.SIGNUP_ENABLED;
  },
  get SETUP_TOKEN() {
    return constantsOverrides.SETUP_TOKEN;
  },
}));

export const createdUser = {
  id: "user-1",
  email: "ada@example.com",
  name: "Ada",
  locale: "en-US",
  notificationSettings: { alert: {} },
};

export const validInvite = {
  id: "invite-1",
  organizationId: "org-1",
  role: "member",
  teamIds: null,
  creator: { name: "Owner", email: "owner@example.com", locale: "en-US" },
};

// Mirrors what signup-form.tsx actually posts: it always sends the field, as `inviteToken ?? ""`,
// so an uninvited sign-up arrives with an empty string rather than undefined.
export const baseInput = { name: "Ada", email: "Ada@Example.com", password: "Password123!", inviteToken: "" };

export const signUp = (
  body: unknown = baseInput,
  extraHeaders: Record<string, string> = SAME_ORIGIN_HEADERS
) =>
  POST(
    new NextRequest("http://localhost/api/internal/signups", {
      method: "POST",
      headers: { ...Object.fromEntries(requestHeaders), "Content-Type": "application/json", ...extraHeaders },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    {}
  );

/** The invariant answer, whichever path the sign-up took. */
export const SUCCESS = { data: { success: true, emailToken: "display-token" } };
/** What the route's own audit entry recorded (failures, since ENG-7094). */
export const auditEvents = () => vi.mocked(queueAuditEvent).mock.calls.map(([event]) => event);

export const acceptInvite = () => {
  vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
  vi.mocked(verifyInviteToken).mockReturnValue({ inviteId: "invite-1", email: "ada@example.com" });
  vi.mocked(getInvite).mockResolvedValue(validInvite as never);
  vi.mocked(acceptInviteInTransaction).mockResolvedValue({ teamIds: [] });
};

afterEach(async () => {
  // Nothing a test scheduled may leak into the next one.
  await flushAfter();
});

/** Captures cookies the route sets and clears, so the response's `Set-Cookie`s can be asserted on. */
export let setCookies: { name: string; value: string; options: unknown }[] = [];

export let deletedCookies: string[] = [];

/** Cookies the request arrives with. */
export let requestCookies: Record<string, string> = {};

export const mockNextRequestData = () => {
  setCookies = [];
  deletedCookies = [];
  requestCookies = {};
  // The host's ambient headers differ from the request's, so a read that bypasses the request scope shows.
  vi.mocked(headers).mockResolvedValue(new Headers({ "x-formbricks-client-ip": "198.51.100.99" }));
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (name in requestCookies ? { name, value: requestCookies[name] } : undefined),
    getAll: () => Object.entries(requestCookies).map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: unknown) => setCookies.push({ name, value, options }),
    delete: (name: string) => deletedCookies.push(name),
  } as never);
};

export const resetRouteMocks = () => {
  vi.resetAllMocks();
  mockNextRequestData();
  constantsOverrides.IS_FORMBRICKS_CLOUD = false;
  constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES = false;
  constantsOverrides.SIGNUP_ENABLED = true;
  constantsOverrides.IS_TURNSTILE_CONFIGURED = false;
  constantsOverrides.TURNSTILE_SECRET_KEY = undefined;
  constantsOverrides.SETUP_TOKEN = undefined;
  vi.mocked(getIsFreshInstance).mockResolvedValue(true);
  vi.mocked(markInstanceSetupCompleted).mockResolvedValue(undefined);
  vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  vi.mocked(getUserByEmail).mockResolvedValue(createdUser as never);
  vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);
  vi.mocked(isPasswordCompromisedError).mockReturnValue(false);
  vi.mocked(queueAuditEvent).mockResolvedValue(undefined);
  vi.mocked(queueAuditEventWithoutRequest).mockResolvedValue(undefined);
  vi.mocked(createEmailToken).mockReturnValue("display-token");
  // Real Better Auth resolves with the user it wrote; the route compares that id against the persisted
  // row to tell a creation from a duplicate (ENG-2091). Matching ids => "created".
  vi.mocked(auth.api.signUpEmail).mockResolvedValue({ user: createdUser } as never);
};

export { constantsOverrides };
