// @vitest-environment node
import * as Sentry from "@sentry/node";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { reportHandlerError } from "./report-error";
import {
  readHostRequestCookies,
  readHostRequestHeaders,
  revalidateHostPage,
  scheduleAfterHostResponse,
} from "./request-host";
import { splitDatabaseUrl } from "./resources";
import { mountableRoutes } from "./route-modules";

const settings = vi.hoisted(() => ({
  IS_PRODUCTION: true,
  SENTRY_DSN: "https://key@sentry.invalid/1" as string | undefined,
}));

vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  init: vi.fn(),
  nativeNodeFetchIntegration: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/constants", () => ({
  get IS_PRODUCTION() {
    return settings.IS_PRODUCTION;
  },
  get SENTRY_DSN() {
    return settings.SENTRY_DSN;
  },
}));
vi.mock("@/lib/sentry/server-options", () => ({
  getSentryServerOptions: (fetchIntegration: unknown) => ({ dsn: settings.SENTRY_DSN, fetchIntegration }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  settings.IS_PRODUCTION = true;
  settings.SENTRY_DSN = "https://key@sentry.invalid/1";
});

describe("sharing the container's database connections", () => {
  test.each([
    ["postgresql://u:p@db:5432/app?connection_limit=10", "5", "5"],
    // The API server also runs the job workers, so the odd connection goes to it.
    ["postgresql://u:p@db:5432/app?connection_limit=7", "4", "3"],
    // Each process needs one, so a total of 1 becomes 2.
    ["postgresql://u:p@db:5432/app?connection_limit=1", "1", "1"],
    ["postgresql://u:p@db:5432/app", "6", "6"],
    ["postgresql://u:p@db:5432/app?connection_limit=0", "6", "6"],
    ["postgresql://u:p@db:5432/app?connection_limit=many", "6", "6"],
  ])("%s", (url, api, next) => {
    const urls = splitDatabaseUrl(url, 12);

    expect(new URL(urls.api).searchParams.get("connection_limit")).toBe(api);
    expect(new URL(urls.next).searchParams.get("connection_limit")).toBe(next);
  });

  test("the rest of the URL is kept", () => {
    const urls = splitDatabaseUrl("postgresql://u:p@db:5432/app?schema=public&sslmode=require", 4);

    expect(urls.api).toBe("postgresql://u:p@db:5432/app?schema=public&sslmode=require&connection_limit=2");
  });
});

describe("asking for the request outside a request", () => {
  test("fails, as the Next.js host does", async () => {
    await expect(readHostRequestHeaders()).rejects.toThrow(
      "getRequestHeaders was called outside a request scope"
    );
    await expect(readHostRequestCookies()).rejects.toThrow(
      "getRequestCookies was called outside a request scope"
    );
    expect(() => scheduleAfterHostResponse(() => undefined)).toThrow(
      "afterResponse was called outside a request scope"
    );
  });

  test("revalidating a page does nothing: the API server holds no page cache", () => {
    expect(revalidateHostPage("/environments/1")).toBeUndefined();
  });
});

describe("an error a handler let escape", () => {
  const request = { method: "POST", route: "/api/v1/webhooks/[token]" };

  test("is logged and sent to Sentry with the route pattern, never the path", () => {
    const error = new Error("boom");

    reportHandlerError(error, request);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ method: "POST", route: "/api/v1/webhooks/[token]" }),
      "An API handler failed"
    );
    expect(Sentry.captureException).toHaveBeenCalledWith(error, { extra: request });
  });

  test("is reported when it is not an Error", () => {
    reportHandlerError("boom", request);

    expect(Sentry.captureException).toHaveBeenCalledWith("boom", { extra: request });
  });

  test("is not reported when it is an expected business error", () => {
    reportHandlerError(new ResourceNotFoundError("Survey", "1"), request);

    expect(logger.error).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

describe("Sentry in the API server", () => {
  test("starts in production when a DSN is set, with the fetch integration that needs no framework", async () => {
    const { initSentry } = await import("./sentry");

    initSentry();

    expect(Sentry.init).toHaveBeenCalledWith({
      dsn: "https://key@sentry.invalid/1",
      fetchIntegration: Sentry.nativeNodeFetchIntegration,
    });
  });

  test.each([
    ["outside production", false, "https://key@sentry.invalid/1"],
    ["without a DSN", true, undefined],
  ])("stays off %s", async (_name, isProduction, dsn) => {
    settings.IS_PRODUCTION = isProduction;
    settings.SENTRY_DSN = dsn;
    const { initSentry } = await import("./sentry");

    initSentry();

    expect(Sentry.init).not.toHaveBeenCalled();
  });
});

describe("the routes the API server mounts", () => {
  test("come from the Next.js route files, the social-preview image route apart", () => {
    const patterns = mountableRoutes.flatMap((route) => route.patterns);

    expect(patterns).toContain("/api/v3/surveys");
    expect(patterns).toContain("/api/v1/management/me");
    expect(patterns.some((pattern) => pattern.startsWith("/storage/"))).toBe(true);
    expect(patterns).not.toContain("/api/v1/client/og");
    expect(new Set(patterns).size).toBe(patterns.length);
  });
});
