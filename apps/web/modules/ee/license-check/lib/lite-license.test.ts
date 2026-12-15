import { describe, expect, test } from "vitest";
import { LITE_LICENSE_REQUEST_URL } from "@/modules/entitlements/lib/go-links";
import { getLiteLicenseRequestUrl } from "./lite-license";

describe("getLiteLicenseRequestUrl", () => {
  test("goes through the formbricks.com/go redirect for the Lite license request", () => {
    const url = new URL(getLiteLicenseRequestUrl("enterprise_settings"));

    expect(LITE_LICENSE_REQUEST_URL).toBe("https://formbricks.com/go/lite-license");
    expect(url.origin + url.pathname).toBe(LITE_LICENSE_REQUEST_URL);
  });

  test("requests a lite license and tags the touchpoint that sent it", () => {
    const url = new URL(getLiteLicenseRequestUrl("two_factor_auth"));

    expect(url.searchParams.get("type")).toBe("lite");
    expect(url.searchParams.get("feature")).toBe("two_factor_auth");
  });

  test("keeps the params the request form reads", () => {
    const url = new URL(getLiteLicenseRequestUrl("workspaces"));

    expect(url.searchParams.get("delivery")).toBe("onpremise");
    expect(url.searchParams.get("source")).toBe("ce");
  });
});
