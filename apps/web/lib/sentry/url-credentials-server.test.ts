import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/constants", () => ({
  SENTRY_DSN: "https://key@sentry.example.com/1",
  SENTRY_RELEASE: "1.2.3",
  SENTRY_ENVIRONMENT: "production",
}));

const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
const ORIGIN = "https://app.example.com";

const REQUESTS = [
  { path: `/c/${TOKEN}`, routePath: "/c/[jwt]" },
  { path: `/i/${TOKEN}`, routePath: "/i/[token]" },
  { path: `/preview/${TOKEN}`, routePath: "/preview/[token]" },
  { path: `/invite?token=${TOKEN}`, routePath: "/invite" },
  { path: `/auth/forgot-password/reset?token=${TOKEN}`, routePath: "/auth/forgot-password/reset" },
  { path: `/api/auth/reset-password/${TOKEN}?callbackURL=%2F`, routePath: "/api/auth/[...all]" },
  { path: `/verify-email-change?token=${TOKEN}`, routePath: "/verify-email-change" },
  { path: `/s/cm9zr4t2b000208l8h2m1aq3c?verify=${TOKEN}`, routePath: "/s/[surveyId]" },
];

/** What the browser sends with a client-side request from `/c/<token>`. */
const ROUTER_STATE = encodeURIComponent(
  JSON.stringify(["", { children: ["c", { children: [["jwt", TOKEN, "d"], {}] }] }])
);

describe.each([
  ["server", () => import("@/sentry.server.config")],
  ["edge", () => import("@/sentry.edge.config")],
])("credentials in request URLs and the %s SDK", (_runtime, loadConfig) => {
  let sent: string[] = [];

  beforeEach(async () => {
    vi.resetModules();
    sent = [];
    await loadConfig();
    vi.spyOn(Sentry.getClient()!.getTransport()!, "send").mockImplementation((envelope) => {
      sent.push(JSON.stringify(envelope));
      return Promise.resolve({ statusCode: 200 });
    });
  });

  afterEach(async () => {
    await Sentry.close();
    // The SDK keeps the first client it finds here, closed or not.
    Reflect.deleteProperty(globalThis, "__SENTRY__");
    vi.restoreAllMocks();
  });

  test.each(REQUESTS)("an error on $path is reported without the token", async ({ path, routePath }) => {
    Sentry.captureRequestError(
      new Error(`render of ${path} failed`),
      {
        path,
        method: "GET",
        headers: {
          host: "app.example.com",
          referer: `${ORIGIN}${path}`,
          "next-url": path,
          "next-router-state-tree": ROUTER_STATE,
        },
      },
      { routerKind: "App Router", routePath, routeType: "render" }
    );
    await Sentry.flush();

    const envelopes = sent.join("\n");
    expect(envelopes).toContain(`GET ${routePath}`);
    expect(envelopes).toContain("[redacted]");
    expect(envelopes).not.toContain(TOKEN);
  });

  test("the request's cookies and credential headers are not reported, by this error or the next", async () => {
    Sentry.captureRequestError(
      new Error("handler failed"),
      {
        path: "/api/v3/surveys",
        method: "POST",
        headers: {
          host: "app.example.com",
          "user-agent": "curl/8.7.1",
          cookie: `__Secure-formbricks.session_token=${TOKEN}; other=${TOKEN}`,
          authorization: `Bearer ${TOKEN}`,
          "x-api-key": `fbk_${TOKEN}`,
          "x-next-credential-header": TOKEN,
        },
      },
      { routerKind: "App Router", routePath: "/api/v3/surveys", routeType: "route" }
    );
    Sentry.captureException(new Error("unrelated"));
    await Sentry.flush();

    const envelopes = sent.join("\n");
    expect(envelopes).toContain("handler failed");
    expect(envelopes).toContain("unrelated");
    expect(envelopes).toContain("curl/8.7.1");
    expect(envelopes).not.toContain(TOKEN);
  });
});
