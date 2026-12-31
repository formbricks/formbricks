// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { getCallbackUrlResponse } from "./callback-url";

vi.mock("@/lib/constants", () => ({ WEBAPP_URL: "https://app.example.com" }));

const at = (query: string) => new URL(`http://0.0.0.0:3000/api/auth/sso-recovery/sign-in${query}`);
const LISTEN = "http://0.0.0.0:3000";
const signedIn = () => Promise.resolve(true);
const signedOut = () => Promise.resolve(false);

describe("the callbackUrl check of the front door", () => {
  test("lets a request without the parameter, or with an empty one, through without a session lookup", async () => {
    const hasSession = vi.fn(signedIn);

    expect(await getCallbackUrlResponse(at(""), LISTEN, hasSession)).toBeNull();
    expect(await getCallbackUrlResponse(at("?callbackUrl="), LISTEN, hasSession)).toBeNull();
    expect(hasSession).not.toHaveBeenCalled();
  });

  test.each(["https://attacker.example/x", "//attacker.example", "javascript:alert(1)", "workspaces"])(
    "refuses %s with 400 whether or not there is a session",
    async (callbackUrl) => {
      const hasSession = vi.fn(signedIn);
      const response = await getCallbackUrlResponse(
        at(`?callbackUrl=${encodeURIComponent(callbackUrl)}`),
        LISTEN,
        hasSession
      );

      expect(response?.status).toBe(400);
      expect(await response?.json()).toEqual({ error: "Invalid callback URL" });
      expect(hasSession).not.toHaveBeenCalled();
    }
  );

  test("lets a valid one through when the browser has no session", async () => {
    expect(await getCallbackUrlResponse(at("?callbackUrl=/workspaces"), LISTEN, signedOut)).toBeNull();
  });

  test("sends a signed-in browser to the URL without running the route", async () => {
    const elsewhere = await getCallbackUrlResponse(
      at("?callbackUrl=https%3A%2F%2Fapp.example.com%2Fworkspaces%3Fa%3D1"),
      LISTEN,
      signedIn
    );
    expect([elsewhere?.status, elsewhere?.headers.get("location")]).toEqual([
      307,
      "https://app.example.com/workspaces?a=1",
    ]);

    // To the address the server listens on, the redirect is a path, as Next.js writes it.
    const sameOrigin = await getCallbackUrlResponse(
      at("?callbackUrl=/workspaces?a=1"),
      "https://app.example.com",
      signedIn
    );
    expect(sameOrigin?.headers.get("location")).toBe("/workspaces?a=1");
  });
});
