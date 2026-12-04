import { describe, expect, test } from "vitest";
import { keepCountryCode, resolveResponseCountry } from "./country";

describe("resolveResponseCountry", () => {
  test("uses the CDN header when the client set no country", () => {
    expect(resolveResponseCountry(undefined, new Headers({ "CF-IPCountry": "DE" }))).toBe("DE");
    expect(resolveResponseCountry(undefined, new Headers({ "CloudFront-Viewer-Country": "US" }))).toBe("US");
  });

  test("prefers Cloudflare's header over CloudFront's", () => {
    const headers = new Headers({ "CF-IPCountry": "DE", "CloudFront-Viewer-Country": "US" });

    expect(resolveResponseCountry(undefined, headers)).toBe("DE");
  });

  test("an explicit client country wins over the CDN header, upper-cased", () => {
    expect(resolveResponseCountry(" fr ", new Headers({ "CF-IPCountry": "DE" }))).toBe("FR");
  });

  test("a client value that is not an assigned country code falls back to the CDN header", () => {
    const headers = new Headers({ "CF-IPCountry": "DE" });

    expect(resolveResponseCountry("Germany", headers)).toBe("DE");
    expect(resolveResponseCountry("D", headers)).toBe("DE");
    expect(resolveResponseCountry(49, headers)).toBe("DE");
    expect(resolveResponseCountry("ZZ", headers)).toBe("DE");
  });

  test("works without any CDN when the client set one", () => {
    expect(resolveResponseCountry("at", new Headers())).toBe("AT");
  });

  test("is unset with neither", () => {
    expect(resolveResponseCountry(undefined, new Headers())).toBeUndefined();
  });

  test("keeps only a two-letter country code from the CDN header, which a respondent can send themselves without a CDN", () => {
    expect(resolveResponseCountry(undefined, new Headers({ "CF-IPCountry": "de" }))).toBe("DE");
    expect(
      resolveResponseCountry(undefined, new Headers({ "CF-IPCountry": "<script>alert(1)</script>" }))
    ).toBe(undefined);
    expect(resolveResponseCountry(undefined, new Headers({ "CF-IPCountry": "Germany" }))).toBeUndefined();
    expect(
      resolveResponseCountry(
        undefined,
        new Headers({ "CF-IPCountry": "XX", "CloudFront-Viewer-Country": "US" })
      )
    ).toBe("US");
    expect(
      resolveResponseCountry(undefined, new Headers({ "CloudFront-Viewer-Country": "x".repeat(500) }))
    ).toBe(undefined);
  });
});

describe("keepCountryCode", () => {
  test("keeps a country a caller set on a response's meta only as a two-letter code", () => {
    expect(keepCountryCode({ country: " fr ", url: "https://example.com" })).toEqual({
      country: "FR",
      url: "https://example.com",
    });
  });

  test("drops any other country a caller set, and leaves the rest of the meta alone", () => {
    expect(keepCountryCode({ country: "Somewhere far away", source: "api" })).toEqual({ source: "api" });
  });

  test("leaves meta without a country as it is", () => {
    const meta: { country?: string; source: string } = { source: "api" };

    expect(keepCountryCode(meta)).toBe(meta);
    expect(keepCountryCode(undefined)).toBeUndefined();
  });
});
