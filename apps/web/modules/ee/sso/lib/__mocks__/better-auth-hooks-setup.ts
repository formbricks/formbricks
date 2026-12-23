import { getOAuthState } from "better-auth/api";
import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { findMatchingLocale } from "@/lib/utils/locale";
import { enforceCredentialSignupBackstop } from "@/modules/auth/lib/credential-signup-backstop";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { getIsSamlSsoEnabled, getIsSsoEnabled } from "@/modules/ee/license-check/lib/utils";
import { gateSsoProvisioning, provisionSsoUserMemberships } from "../sso-provisioning";
import { startSsoRecovery } from "../sso-recovery";

// Spread the REAL module: only `getOAuthState` and the middleware wrapper need stubbing. A hand-rolled
// `APIError` class cannot stand in here — Better Auth identifies one by `instanceof` or `name ===
// "APIError"`, and a local subclass of Error reports `name === "Error"`, so every `isAPIError` branch
// the reject now depends on would take the wrong path while these tests still passed.
vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getOAuthState: vi.fn(),
  // Passthrough so the wrapped hook is testable directly as its inner function.
  createAuthMiddleware: (fn: unknown) => fn,
}));
vi.mock("@formbricks/database", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
// The unverified-sign-up signal (ENG-2589) is asserted through both of its channels.
const { loggerWarn, loggerError, loggerWithContext } = vi.hoisted(() => {
  const warn = vi.fn();
  return { loggerWarn: warn, loggerError: vi.fn(), loggerWithContext: vi.fn(() => ({ warn })) };
});
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: loggerWithContext, warn: loggerWarn, error: loggerError },
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEventBackground: vi.fn() }));
vi.mock("@/lib/posthog", () => ({ identifyPostHogPerson: vi.fn() }));
vi.mock("@/lib/utils/locale", () => ({ findMatchingLocale: vi.fn() }));
vi.mock("../sso-provisioning", () => ({
  gateSsoProvisioning: vi.fn(),
  provisionSsoUserMemberships: vi.fn(),
}));
vi.mock("../sso-recovery", () => ({ startSsoRecovery: vi.fn() }));
// The credential policy is its own module now (credential-signup-backstop.test.ts covers it); here it
// is mocked so the hook's routing to it can be asserted without re-testing the policy itself.
vi.mock("@/modules/auth/lib/credential-signup-backstop", () => ({
  enforceCredentialSignupBackstop: vi.fn(),
}));

vi.mock("@/modules/auth/lib/setup-authorization", () => ({
  SETUP_PROOF_COOKIE_NAME: "formbricks.setup_proof",
  bindSetupProofToSsoSignIn: vi.fn(() => Promise.resolve(undefined)),
  getBoundSetupProof: vi.fn((proof: string | null) => Promise.resolve(proof ?? undefined)),
}));
const constants = vi.hoisted(() => ({ WEBAPP_URL: "http://localhost:3000" }));
vi.mock("@/lib/constants", () => ({
  get WEBAPP_URL() {
    return constants.WEBAPP_URL;
  },
}));
vi.mock("@/lib/instance/service", () => ({
  markInstanceSetupCompleted: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsSsoEnabled: vi.fn(),
  getIsSamlSsoEnabled: vi.fn(),
}));

// Better Auth's INTERNAL endpoint path, which 1.7 serves at `/callback/:id`. Not the public SSO callback
// URL — that stays `/api/auth/oauth2/callback/{providerId}`, pinned (ENG-2343) and mapped onto this one.
export const callbackCtx = {
  path: "/callback/:providerId",
  params: { providerId: "openid" },
  getCookie: (name: string) => (name === "formbricks.setup_proof" ? "setup-proof" : null),
};
export const provisionDecision = {
  action: "provision" as const,
  organizationId: "org-1",
  assignToDefaultTeam: false,
  signupSource: "direct" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findMatchingLocale).mockResolvedValue("en-US");
  vi.mocked(getOAuthState).mockResolvedValue({ callbackURL: "/" } as never);
  vi.mocked(gateSsoProvisioning).mockResolvedValue(provisionDecision);
  vi.mocked(provisionSsoUserMemberships).mockResolvedValue({ inviteSpent: false });
  vi.mocked(getIsSsoEnabled).mockResolvedValue(true);
  vi.mocked(getIsSamlSsoEnabled).mockResolvedValue(true);
  vi.mocked(enforceCredentialSignupBackstop).mockResolvedValue(undefined);
  // The real helper is async and returns a promise the caller attaches a `.catch` to; a bare `vi.fn()`
  // would return undefined and make that call throw for reasons the code under test never causes.
  vi.mocked(queueAuditEventBackground).mockResolvedValue(undefined);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1",
    email: "a@b.com",
    locale: "en-US",
  } as never);
  vi.mocked(startSsoRecovery).mockResolvedValue("/auth/verification-requested?x=1");
  vi.mocked(markInstanceSetupCompleted).mockResolvedValue(undefined);
});

export { loggerError, loggerWarn, loggerWithContext };

export { constants };
