import { afterEach, beforeEach, expect, test, vi } from "vitest";

const loadGetRequestCsp = async (isFormbricksCloud: boolean) => {
  vi.doMock("@/lib/env", () => ({ env: {} }));
  vi.doMock("@/lib/constants", () => ({
    E2E_TESTING: false,
    FORMBRICKS_APP_URL: undefined,
    IS_DEVELOPMENT: false,
    IS_FORMBRICKS_CLOUD: isFormbricksCloud,
    IS_FORMBRICKS_SURVEYS_CONFIGURED: false,
    IS_PRODUCTION: true,
    S3_BUCKET_NAME: undefined,
    S3_ENDPOINT_URL: undefined,
    S3_FORCE_PATH_STYLE: false,
    S3_REGION: undefined,
    SENTRY_DSN: undefined,
    WEBAPP_URL: "https://app.example.com",
  }));
  return (await import("./request-csp")).getRequestCsp;
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock("@/lib/env");
  vi.doUnmock("@/lib/constants");
});

// Only self-hosted surveys run the owner's custom head scripts, which connect to hosts we can't list.
test.each([
  { instance: "Cloud", isFormbricksCloud: true, reportOnly: "require-trusted-types-for 'script'" },
  { instance: "self-hosted", isFormbricksCloud: false, reportOnly: undefined },
])("a $instance survey page gets that instance's policy", async ({ isFormbricksCloud, reportOnly }) => {
  const getRequestCsp = await loadGetRequestCsp(isFormbricksCloud);
  const { policy, reportOnlyPolicy } = getRequestCsp("/s/survey1");
  const connectSrc = policy?.split("; ").find((part) => part.startsWith("connect-src "));
  expect(connectSrc?.split(" ").includes("https:")).toBe(!isFormbricksCloud);
  expect(reportOnlyPolicy).toBe(reportOnly);
});
