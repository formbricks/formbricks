// @vitest-environment node
import { describe, expect, test } from "vitest";
import { toControlFlowResponse } from "./control-flow";

const withDigest = (digest: unknown) => Object.assign(new Error("control flow"), { digest });

describe("toControlFlowResponse", () => {
  test.each([
    ["NEXT_REDIRECT;replace;/auth/login;307;", 307, "/auth/login"],
    ["NEXT_REDIRECT;push;https://example.com/a;b?c=1;308;", 308, "https://example.com/a;b?c=1"],
    ["NEXT_REDIRECT;push;/x;303;", 303, "/x"],
  ])("%s", (digest, status, location) => {
    const response = toControlFlowResponse(withDigest(digest));
    expect([response?.status, response?.headers.get("location"), response?.body]).toEqual([
      status,
      location,
      null,
    ]);
  });

  test.each([401, 403, 404])("an HTTP fallback error answers %i with no body", (status) => {
    const response = toControlFlowResponse(withDigest(`NEXT_HTTP_ERROR_FALLBACK;${status}`));
    expect([response?.status, response?.body]).toEqual([status, null]);
  });

  test.each([
    ["an ordinary error", new Error("boom")],
    ["a thrown string", "NEXT_REDIRECT;replace;/x;307;"],
    ["a digest that is not text", withDigest(404)],
    ["a redirect without a target", withDigest("NEXT_REDIRECT;replace;;307;")],
    ["a redirect with a status that is not one", withDigest("NEXT_REDIRECT;replace;/x;200;")],
    ["a fallback with a status Next.js does not use", withDigest("NEXT_HTTP_ERROR_FALLBACK;500")],
    ["another digest", withDigest("DYNAMIC_SERVER_USAGE")],
  ])("%s is not control flow", (_name, error) => {
    expect(toControlFlowResponse(error)).toBeNull();
  });
});
