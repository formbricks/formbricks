import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireDeletionConfirmationBeforeHandler } from "@/modules/account/lib/better-auth-account-deletion";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { ssoLicenseGateBeforeHandler } from "@/modules/ee/sso/lib/better-auth-hooks";
import { runBeforeAuthHooks } from "./auth-request-hooks";
import { hibpBreachCheckBeforeHandler } from "./better-auth-hibp";
import { passwordByteLimitBeforeHandler } from "./better-auth-password-bytes";
import { requirePasswordResetEnabledBeforeHandler } from "./better-auth-password-reset-gate";
import { signInBudgetBeforeHandler } from "./better-auth-sign-in-budget";
import { trustDeviceBeforeHandler } from "./better-auth-trust-device-gate";
import { twoFactorBeforeHandler } from "./better-auth-two-factor";
import { healCredentialAccountIssuerBeforeHandler } from "./credential-issuer-heal";
import { restrictDashboardViewerConsentBeforeHandler } from "./dashboard-viewer-oauth-consent";
import { requireValidMcpGrantOnConsentBeforeHandler } from "./mcp-grant-consent";
import { revokeOAuthConsentBeforeHandler } from "./mcp-grant-revocation";
import { snapshotConsentBeforeApprovalHandler } from "./oauth-consent-change";
import { oauthGrantReadsSessionStoreBeforeHandler } from "./oauth-grant-session-store";
import { boundOAuthRecordsBeforeHandler } from "./oauth-record-bounds";
import { refuseCodeIssuedBeforeRevocationBeforeHandler } from "./oauth-revocation-marker";
import { rememberPasswordResetUserBeforeHandler } from "./password-reset-follow-ups";
import { signupPolicyBeforeHandler } from "./signup-policy";

const constants = vi.hoisted(() => ({ passwordResetDisabled: false }));
vi.mock("@/lib/constants", () => ({
  get PASSWORD_RESET_DISABLED() {
    return constants.passwordResetDisabled;
  },
}));
vi.mock("@/modules/account/lib/better-auth-account-deletion", () => ({
  requireDeletionConfirmationBeforeHandler: vi.fn(),
}));
vi.mock("@/modules/ee/sso/lib/better-auth-hooks", () => ({ ssoLicenseGateBeforeHandler: vi.fn() }));
vi.mock("./after-auth-hooks", () => ({ runAfterAuthHooks: vi.fn() }));
vi.mock("./better-auth-hibp", () => ({ hibpBreachCheckBeforeHandler: vi.fn() }));
vi.mock("./better-auth-password-bytes", () => ({ passwordByteLimitBeforeHandler: vi.fn() }));
vi.mock("./better-auth-password-reset-gate", () => ({ requirePasswordResetEnabledBeforeHandler: vi.fn() }));
vi.mock("./better-auth-sign-in-budget", () => ({ signInBudgetBeforeHandler: vi.fn() }));
vi.mock("./better-auth-trust-device-gate", () => ({ trustDeviceBeforeHandler: vi.fn() }));
vi.mock("./better-auth-two-factor", () => ({ twoFactorBeforeHandler: vi.fn() }));
vi.mock("./credential-issuer-heal", () => ({ healCredentialAccountIssuerBeforeHandler: vi.fn() }));
vi.mock("./dashboard-viewer-oauth-consent", () => ({ restrictDashboardViewerConsentBeforeHandler: vi.fn() }));
vi.mock("./mcp-grant-consent", () => ({ requireValidMcpGrantOnConsentBeforeHandler: vi.fn() }));
vi.mock("./mcp-grant-revocation", () => ({ revokeOAuthConsentBeforeHandler: vi.fn() }));
vi.mock("./oauth-consent-change", () => ({ snapshotConsentBeforeApprovalHandler: vi.fn() }));
vi.mock("./oauth-grant-session-store", () => ({ oauthGrantReadsSessionStoreBeforeHandler: vi.fn() }));
vi.mock("./oauth-record-bounds", () => ({ boundOAuthRecordsBeforeHandler: vi.fn() }));
vi.mock("./oauth-revocation-marker", () => ({ refuseCodeIssuedBeforeRevocationBeforeHandler: vi.fn() }));
vi.mock("./password-reset-follow-ups", () => ({ rememberPasswordResetUserBeforeHandler: vi.fn() }));
vi.mock("./signup-policy", () => ({ signupPolicyBeforeHandler: vi.fn() }));

const ctx = { path: "/any" } as unknown as AuthHookContext;

/** Every handler, in the order the before hook must run them. */
const ORDER = [
  boundOAuthRecordsBeforeHandler,
  signInBudgetBeforeHandler,
  ssoLicenseGateBeforeHandler,
  requireDeletionConfirmationBeforeHandler,
  requirePasswordResetEnabledBeforeHandler,
  signupPolicyBeforeHandler,
  passwordByteLimitBeforeHandler,
  hibpBreachCheckBeforeHandler,
  rememberPasswordResetUserBeforeHandler,
  healCredentialAccountIssuerBeforeHandler,
  trustDeviceBeforeHandler,
  twoFactorBeforeHandler,
  oauthGrantReadsSessionStoreBeforeHandler,
  requireValidMcpGrantOnConsentBeforeHandler,
  snapshotConsentBeforeApprovalHandler,
  restrictDashboardViewerConsentBeforeHandler,
  refuseCodeIssuedBeforeRevocationBeforeHandler,
  revokeOAuthConsentBeforeHandler,
] as const;

const callOrder = (handler: (typeof ORDER)[number]) => vi.mocked(handler).mock.invocationCallOrder[0];

describe("runBeforeAuthHooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    constants.passwordResetDisabled = false;
    vi.mocked(trustDeviceBeforeHandler).mockReturnValue(undefined);
    vi.mocked(twoFactorBeforeHandler).mockResolvedValue(undefined);
    vi.mocked(restrictDashboardViewerConsentBeforeHandler).mockResolvedValue(undefined);
    vi.mocked(revokeOAuthConsentBeforeHandler).mockResolvedValue(undefined);
  });

  test("runs every handler once, in order, on the request's context", async () => {
    await runBeforeAuthHooks(ctx);

    for (const handler of ORDER) expect(handler).toHaveBeenCalledOnce();
    const orders = ORDER.map(callOrder);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(boundOAuthRecordsBeforeHandler).toHaveBeenCalledWith(ctx);
    expect(oauthGrantReadsSessionStoreBeforeHandler).toHaveBeenCalledWith(ctx);
  });

  test.each([true, false])(
    "passes the operator's password-reset switch (PASSWORD_RESET_DISABLED=%s) to the reset gate",
    async (disabled) => {
      constants.passwordResetDisabled = disabled;

      await runBeforeAuthHooks(ctx);

      expect(requirePasswordResetEnabledBeforeHandler).toHaveBeenCalledWith(ctx, disabled);
    }
  );

  test("returns the trust-device refusal and runs nothing after it", async () => {
    const refusal = { context: {} };
    vi.mocked(trustDeviceBeforeHandler).mockReturnValue(refusal as never);

    expect(await runBeforeAuthHooks(ctx)).toBe(refusal);
    expect(twoFactorBeforeHandler).not.toHaveBeenCalled();
    expect(oauthGrantReadsSessionStoreBeforeHandler).not.toHaveBeenCalled();
    expect(revokeOAuthConsentBeforeHandler).not.toHaveBeenCalled();
  });

  test("returns what the two-factor verify hook answers and runs nothing after it", async () => {
    const patched = { context: { body: { code: "123456" } } };
    vi.mocked(twoFactorBeforeHandler).mockResolvedValue(patched);

    expect(await runBeforeAuthHooks(ctx)).toBe(patched);
    expect(twoFactorBeforeHandler).toHaveBeenCalledWith(ctx);
    expect(oauthGrantReadsSessionStoreBeforeHandler).not.toHaveBeenCalled();
    expect(revokeOAuthConsentBeforeHandler).not.toHaveBeenCalled();
  });

  test("returns the viewer's trimmed consent and runs nothing after it", async () => {
    const trimmed = { context: { body: {} } };
    vi.mocked(restrictDashboardViewerConsentBeforeHandler).mockResolvedValue(trimmed);

    expect(await runBeforeAuthHooks(ctx)).toBe(trimmed);
    expect(refuseCodeIssuedBeforeRevocationBeforeHandler).not.toHaveBeenCalled();
    expect(revokeOAuthConsentBeforeHandler).not.toHaveBeenCalled();
  });

  test("returns what the consent revocation answers", async () => {
    const answer = new Response(null, { status: 200 });
    vi.mocked(revokeOAuthConsentBeforeHandler).mockResolvedValue(answer as never);

    expect(await runBeforeAuthHooks(ctx)).toBe(answer);
  });

  test("stops at the first handler that throws", async () => {
    vi.mocked(signInBudgetBeforeHandler).mockRejectedValueOnce(new Error("locked"));

    await expect(runBeforeAuthHooks(ctx)).rejects.toThrow("locked");
    expect(ssoLicenseGateBeforeHandler).not.toHaveBeenCalled();
  });
});
