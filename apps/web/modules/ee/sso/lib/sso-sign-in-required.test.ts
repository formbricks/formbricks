import { describe, expect, test } from "vitest";
import {
  SSO_SIGN_IN_REQUIRED_CODE,
  formatSsoSignInRequiredProviders,
  getSsoSignInRequiredProviderNames,
} from "./sso-sign-in-required";

describe("getSsoSignInRequiredProviderNames", () => {
  test("reads the provider names off an SSO-required refusal, as the client receives it", async () => {
    // The auth client spreads the response body into its error and adds the status.
    const error = {
      code: SSO_SIGN_IN_REQUIRED_CODE,
      message: "Password sign-in is off for accounts that use single sign-on.",
      providerNames: ["Google", "Microsoft"],
      status: 403,
      statusText: "Forbidden",
    };

    expect(getSsoSignInRequiredProviderNames(error)).toEqual(["Google", "Microsoft"]);
  });

  test.each([
    ["a wrong password", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }],
    ["another error carrying names", { code: "OTHER", providerNames: ["Google"] }],
    ["a refusal without names", { code: SSO_SIGN_IN_REQUIRED_CODE }],
    ["a refusal with an empty list", { code: SSO_SIGN_IN_REQUIRED_CODE, providerNames: [] }],
    ["a refusal whose names are not strings", { code: SSO_SIGN_IN_REQUIRED_CODE, providerNames: [1, ""] }],
    ["no error object", null],
    ["a string", "SSO_SIGN_IN_REQUIRED"],
  ])("is null for %s, so the form falls back to its generic message", (_label, error) => {
    expect(getSsoSignInRequiredProviderNames(error)).toBeNull();
  });
});

describe("formatSsoSignInRequiredProviders", () => {
  const refusal = (...providerNames: string[]) => ({ code: SSO_SIGN_IN_REQUIRED_CODE, providerNames });

  test.each([
    ["en-US", ["Google"], "Google"],
    ["en-US", ["Google", "Acme SSO"], "Google or Acme SSO"],
    ["de-DE", ["Google", "Acme SSO"], "Google oder Acme SSO"],
    ["fr-FR", ["Google", "Microsoft", "Acme SSO"], "Google, Microsoft ou Acme SSO"],
    [undefined, ["Google", "Acme SSO"], "Google or Acme SSO"],
  ])("joins the names as alternatives in %s", (locale, names, expected) => {
    expect(formatSsoSignInRequiredProviders(refusal(...names), locale)).toBe(expected);
  });

  test("is null for any other error, so the form shows its generic message", () => {
    expect(formatSsoSignInRequiredProviders({ code: "INVALID_EMAIL_OR_PASSWORD" }, "en-US")).toBeNull();
  });
});
