import { describe, expect, test } from "vitest";
import { createEndingRedirects } from "./ending-redirect";

/** Records each redirect `redirectOnce` runs, and reports whether it navigated. */
const recorder = () => {
  const calls: string[] = [];
  const redirect =
    (url: string, navigated = true) =>
    () => {
      calls.push(url);
      return navigated;
    };
  return { calls, redirect };
};

describe("createEndingRedirects", () => {
  test("redirects once per ending, and a different ending in the same card still redirects", () => {
    const redirects = createEndingRedirects();
    const { calls, redirect } = recorder();

    redirects.redirectOnce("ending-a", redirect("https://example.com/a"));
    // A new recall map re-runs the effect for the same ending: no second navigation.
    redirects.redirectOnce("ending-a", redirect("https://example.com/a?again"));
    redirects.redirectOnce("ending-b", redirect("https://example.com/b"));

    expect(calls).toStrictEqual(["https://example.com/a", "https://example.com/b"]);
  });

  test("an ending the card returns to after another never redirects again", () => {
    const redirects = createEndingRedirects();
    const { calls, redirect } = recorder();

    redirects.redirectOnce("ending-a", redirect("https://example.com/a"));
    redirects.redirectOnce("ending-b", redirect("https://example.com/b"));
    redirects.redirectOnce("ending-a", redirect("https://example.com/a?again"));

    expect(calls).toStrictEqual(["https://example.com/a", "https://example.com/b"]);
  });

  test("an ending whose redirect was refused redirects on the next try, then never again", () => {
    // A URL that is unsafe until the response ID arrives is refused, not dispatched (ENG-6864).
    const redirects = createEndingRedirects();
    const { calls, redirect } = recorder();

    redirects.redirectOnce("ending-a", redirect("https://", false));
    redirects.redirectOnce("ending-a", redirect("https://r1"));
    redirects.redirectOnce("ending-a", redirect("https://r2"));

    expect(calls).toStrictEqual(["https://", "https://r1"]);
  });
});
