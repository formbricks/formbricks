import { beforeEach, describe, expect, test, vi } from "vitest";
import { getOfferedSsoProviders } from "./linked-sso-providers";
import { requireSsoSignInForSsoLinkedUser } from "./sso-password-sign-in-gate";

vi.mock("server-only", () => ({}));

vi.mock("./linked-sso-providers", () => ({ getOfferedSsoProviders: vi.fn() }));

vi.mock("@/lib/constants", () => ({ OIDC_DISPLAY_NAME: undefined }));

const linkedUser = { id: "user-1", identityProvider: "google" as const };

beforeEach(() => {
  vi.resetAllMocks();
  // The worst case for the password-sign-in flag: the provider is offered, so only the flag keeps the gate off.
  vi.mocked(getOfferedSsoProviders).mockResolvedValue(["google"]);
});

describe("requireSsoSignInForSsoLinkedUser", () => {
  test("refuses a password sign-in while a linked provider is offered", async () => {
    await expect(requireSsoSignInForSsoLinkedUser(linkedUser, true)).rejects.toMatchObject({
      body: {
        code: "SSO_SIGN_IN_REQUIRED",
        message: "Password sign-in is off for accounts that use single sign-on.",
        providerNames: ["Google"],
      },
    });
  });

  test("leaves every other session alone without looking anything up", async () => {
    await expect(requireSsoSignInForSsoLinkedUser(linkedUser, false)).resolves.toBeUndefined();
    expect(getOfferedSsoProviders).not.toHaveBeenCalled();
  });

  test("lets the password sign in while none of the user's providers is offered", async () => {
    vi.mocked(getOfferedSsoProviders).mockResolvedValue([]);

    await expect(requireSsoSignInForSsoLinkedUser(linkedUser, true)).resolves.toBeUndefined();
  });

  test("fails closed when the provider lookup fails", async () => {
    vi.mocked(getOfferedSsoProviders).mockRejectedValue(new Error("db down"));

    await expect(requireSsoSignInForSsoLinkedUser(linkedUser, true)).rejects.toThrow("db down");
  });
});
