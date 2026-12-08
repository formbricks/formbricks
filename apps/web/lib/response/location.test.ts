import { describe, expect, test } from "vitest";
import { resolveResponseLocation } from "./location";

const cloudflare = { "CF-IPLatitude": "52.52437", "CF-IPLongitude": "13.41053" };
const cloudfront = { "CloudFront-Viewer-Latitude": "47.9524", "CloudFront-Viewer-Longitude": "-122.3032" };

describe("resolveResponseLocation", () => {
  test("uses the CDN headers when the client set no pair", () => {
    expect(resolveResponseLocation(undefined, undefined, new Headers(cloudflare))).toEqual({
      latitude: 52.52437,
      longitude: 13.41053,
    });
    expect(resolveResponseLocation(undefined, undefined, new Headers(cloudfront))).toEqual({
      latitude: 47.9524,
      longitude: -122.3032,
    });
  });

  test("prefers Cloudflare's pair over CloudFront's", () => {
    const headers = new Headers({ ...cloudflare, ...cloudfront });

    expect(resolveResponseLocation(undefined, undefined, headers)).toEqual({
      latitude: 52.52437,
      longitude: 13.41053,
    });
  });

  test("an explicit client pair wins over the CDN headers", () => {
    expect(resolveResponseLocation(38.9, -77.04, new Headers(cloudflare))).toEqual({
      latitude: 38.9,
      longitude: -77.04,
    });
  });

  test("half a client pair, or one out of range, falls back to the CDN pair as a whole", () => {
    const headers = new Headers(cloudflare);
    const expected = { latitude: 52.52437, longitude: 13.41053 };

    expect(resolveResponseLocation(38.9, undefined, headers)).toEqual(expected);
    expect(resolveResponseLocation(95, -77.04, headers)).toEqual(expected);
  });

  test("never takes the two halves from different headers", () => {
    const headers = new Headers({ "CF-IPLatitude": "52.52437", "CloudFront-Viewer-Longitude": "-122.3032" });

    expect(resolveResponseLocation(undefined, undefined, headers)).toBeUndefined();
  });

  test("works without any CDN when the client set one", () => {
    expect(resolveResponseLocation("38.9", "-77.04", new Headers())).toEqual({
      latitude: 38.9,
      longitude: -77.04,
    });
  });

  test("is unset with neither", () => {
    expect(resolveResponseLocation(undefined, undefined, new Headers())).toBeUndefined();
  });
});
