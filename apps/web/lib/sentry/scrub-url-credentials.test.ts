import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, test } from "vitest";
import { scrubUrlCredentials } from "./scrub-url-credentials";

const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
const PATH = `/api/v3/workflows/cm9zr4t2b000208l8h2m1aq3c/webhook/${TOKEN}`;

describe("scrubUrlCredentials", () => {
  test("removes the token from every part of an event that can carry a request path", () => {
    const event = {
      transaction: `POST ${PATH}`,
      request: { url: `https://app.example.com${PATH}`, headers: { referer: `https://x.test${PATH}` } },
      exception: { values: [{ type: "Error", value: `fetch ${PATH} failed` }] },
      breadcrumbs: [{ category: "http", data: { url: PATH }, message: `POST ${PATH}` }],
      tags: { path: PATH },
      extra: { nested: [{ deep: { url: PATH } }] },
      contexts: { trace: { data: { "http.target": PATH } } },
    } as unknown as ErrorEvent;

    const scrubbed = scrubUrlCredentials(event);

    expect(JSON.stringify(scrubbed)).not.toContain(TOKEN);
    expect(scrubbed.request?.url).toBe(
      "https://app.example.com/api/v3/workflows/cm9zr4t2b000208l8h2m1aq3c/webhook/[redacted]"
    );
  });

  test("removes every value from a query string sent without its question mark", () => {
    const event = { request: { query_string: `token=${TOKEN}&lang=de` } } as unknown as ErrorEvent;

    expect(scrubUrlCredentials(event).request?.query_string).toBe("token=[redacted]&lang=[redacted]");
  });

  test("keeps only the request headers that help debugging, in any case, and no cookies or body", () => {
    const event = {
      request: {
        url: "https://app.example.com/api/v3/surveys",
        method: "POST",
        cookies: { session: "secret" },
        data: '{"password":"secret"}',
        headers: {
          "User-Agent": "curl",
          "X-Request-Id": "r-1",
          Cookie: "session=secret",
          "X-Api-Key": "secret",
        },
      },
    } as unknown as ErrorEvent;

    expect(scrubUrlCredentials(event).request).toEqual({
      url: "https://app.example.com/api/v3/surveys",
      method: "POST",
      headers: { "User-Agent": "curl", "X-Request-Id": "r-1" },
    });
  });

  test("leaves an event without a Secret URL untouched", () => {
    const event = { transaction: "GET /api/v3/surveys", tags: { a: 1 } } as unknown as ErrorEvent;

    expect(scrubUrlCredentials(event)).toEqual(event);
  });
});
