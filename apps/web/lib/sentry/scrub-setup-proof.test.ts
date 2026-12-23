import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, test } from "vitest";
import { scrubSetupProof } from "./scrub-setup-proof";

const PROOF = "1798000000.q8Zk3vT1xN2yR5wP7mC4bA";

describe("scrubSetupProof", () => {
  test.each(["formbricks.setup_proof", "__Host-formbricks.setup_proof"])(
    "removes the %s cookie and keeps the rest of the request",
    (cookie) => {
      const event = {
        message: "failed",
        request: {
          url: "https://app.example.com/setup/signup",
          headers: { host: "app.example.com", cookie: `a=1; ${cookie}=${PROOF}; b=2` },
          cookies: { a: "1", [cookie]: PROOF },
        },
      } as unknown as ErrorEvent;

      expect(scrubSetupProof(event)).toEqual({
        message: "failed",
        request: {
          url: "https://app.example.com/setup/signup",
          headers: { host: "app.example.com", cookie: `a=1; ${cookie}=[redacted]; b=2` },
          cookies: { a: "1", [cookie]: "[redacted]" },
        },
      });
    }
  );

  test("finds the header in any case", () => {
    const event = {
      request: { headers: { Cookie: `formbricks.setup_proof=${PROOF}` } },
    } as unknown as ErrorEvent;

    expect(JSON.stringify(scrubSetupProof(event))).not.toContain(PROOF);
  });

  test("drops the request body, which holds the token when someone enters it", () => {
    const event = {
      request: { url: "https://app.example.com/api", data: '{"token":"abc"}' },
    } as unknown as ErrorEvent;

    expect(scrubSetupProof(event)).toEqual({ request: { url: "https://app.example.com/api" } });
  });

  test("leaves an event without a request as it is", () => {
    const event = { message: "failed" } as unknown as ErrorEvent;

    expect(scrubSetupProof(event)).toBe(event);
  });
});
