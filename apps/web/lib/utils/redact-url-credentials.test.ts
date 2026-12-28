import { describe, expect, test } from "vitest";
import { redactUrlCredentials } from "./redact-url-credentials";

const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJjb250YWN0SWQiOiJ4In0.c2lnbmF0dXJl";

describe("redactUrlCredentials", () => {
  test.each([
    [`https://app.example.com/c/${JWT}`, "https://app.example.com/c/[redacted]"],
    [
      `https://app.example.com/base/path/i/${TOKEN}?lang=de`,
      "https://app.example.com/base/path/i/[redacted]?lang=[redacted]",
    ],
    [`https://app.example.com/preview/${TOKEN}`, "https://app.example.com/preview/[redacted]"],
    [`app:///c/${JWT}`, "app:///c/[redacted]"],
    [`/C/${JWT}/`, "/C/[redacted]/"],
    [
      `/api/auth/reset-password/${TOKEN}?callbackURL=%2Freset`,
      "/api/auth/reset-password/[redacted]?callbackURL=[redacted]",
    ],
    [`/invite?token=${JWT}`, "/invite?token=[redacted]"],
    [`/auth/signup?inviteToken=${JWT}&email=a%40b.c`, "/auth/signup?inviteToken=[redacted]&email=[redacted]"],
    [`/auth/login?callbackUrl=/invite?token=${JWT}`, "/auth/login?callbackUrl=[redacted]"],
    [`/cb#access_token=${TOKEN}&state=x`, "/cb#access_token=[redacted]&state=[redacted]"],
    [`/x?next=%2Fc%2F${JWT}`, "/x?next=[redacted]"],
    [`failed: %2Finvite%3Ftoken%3D${JWT}%26a%3Db`, "failed: %2Finvite%3Ftoken%3D[redacted]%26a%3D[redacted]"],
    [
      `%2Fauth%2Flogin%3FcallbackUrl%3D%252Finvite%253Ftoken%253D${JWT}`,
      "%2Fauth%2Flogin%3FcallbackUrl%3D[redacted]",
    ],
    ["%2Fx%3Ffilter%5Bemail%5D%3Da%40b.c%26p%3D1", "%2Fx%3Ffilter%5Bemail%5D%3D[redacted]%26p%3D[redacted]"],
    ["/x?email=o'brien@example.com", "/x?email=[redacted]"],
    [`failed: %2Fc%2F${JWT}`, "failed: %2Fc%2F[redacted]"],
    [`failed: %252Fc%252F${JWT}`, "failed: %252Fc%252F[redacted]"],
    [`failed: %252Finvite%253Ftoken%253D${JWT}`, "failed: %252Finvite%253Ftoken%253D[redacted]"],
    [
      `https://react.dev/errors/31?args[]=%2Fc%2F${JWT}`,
      "https://react.dev/errors/31?args[]=%2Fc%2F[redacted]",
    ],
    [`GET "/s/abc?verify=${JWT}" failed twice`, 'GET "/s/abc?verify=[redacted]" failed twice'],
  ])("redacts %s", (value, expected) => {
    expect(redactUrlCredentials(value)).toBe(expected);
    expect(redactUrlCredentials(expected)).toBe(expected);
  });

  test.each([
    "https://app.example.com/workspaces/cm9zr4t2b000208l8h2m1aq3c/surveys#top",
    "GET /c/[jwt]",
    "/app/.next/server/app/c/[jwt]/page.js",
    "/src/i/index.ts",
    "Minified React error #418; visit https://react.dev/errors/418?args[]=HTML&args[]= for the full message",
    "Is a = b? See issue #123 & retry",
  ])("keeps %s", (value) => {
    expect(redactUrlCredentials(value)).toBe(value);
  });
});
