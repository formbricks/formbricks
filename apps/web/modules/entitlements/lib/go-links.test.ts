import { describe, expect, test } from "vitest";
import {
  EXPERIENCE_SUITE_CONTACT_URL,
  LITE_LICENSE_REQUEST_URL,
  PRO_LICENSE_CHECKOUT_URL,
  PRO_LICENSE_PORTAL_URL,
  getRequestFeatureUrl,
} from "./go-links";

describe("go links", () => {
  test("every fixed outbound link goes through a formbricks.com/go redirect", () => {
    for (const url of [
      PRO_LICENSE_CHECKOUT_URL,
      PRO_LICENSE_PORTAL_URL,
      EXPERIENCE_SUITE_CONTACT_URL,
      LITE_LICENSE_REQUEST_URL,
    ]) {
      expect(url.startsWith("https://formbricks.com/go/")).toBe(true);
    }
  });

  test("the Pro license checkout and the customer portal are different redirects", () => {
    expect(PRO_LICENSE_CHECKOUT_URL).not.toBe(PRO_LICENSE_PORTAL_URL);
  });

  test("a feature request names the module and the way of running", () => {
    expect(getRequestFeatureUrl({ module: "workflows", deployment: "self-hosted" })).toBe(
      "https://formbricks.com/go/request-feature?type=self-hosted&feature=workflows"
    );
    expect(getRequestFeatureUrl({ module: "unify-feedback", deployment: "cloud" })).toBe(
      "https://formbricks.com/go/request-feature?type=cloud&feature=unify-feedback"
    );
  });
});
