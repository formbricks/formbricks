import { describe, expect, test } from "vitest";
import {
  ZClientResponseInput,
  ZClientResponseUpdateInput,
  ZResponseFilterCriteria,
  ZResponseFilterCriteriaFromJson,
  ZResponseInput,
  ZResponseMeta,
  ZResponseUpdate,
  pickAutoCapturedResponseMeta,
} from "./responses";

/** Everything the renderer snapshots at display time, in one object (ENG-1841). */
const fullAutoCapturedMeta = {
  pagePath: "/checkout",
  pageReferrer: "https://news.example.org/weekly",
  utmSource: "news",
  utmMedium: "email",
  utmCampaign: "august-launch",
  utmTerm: "checkout",
  utmContent: "hero-cta",
  screenWidth: 2560,
  screenHeight: 1440,
  viewportWidth: 1280,
  viewportHeight: 800,
  timezone: "Europe/Berlin",
  locale: "de-AT",
};

describe("ZResponseMeta", () => {
  test("accepts a full new-shape meta, server-derived parts included", () => {
    const meta = {
      ...fullAutoCapturedMeta,
      source: "app",
      url: "https://shop.example.com/checkout",
      userAgent: { browser: "Chrome", os: "macOS", device: "desktop" },
      country: "DE",
      action: "Clicked Checkout",
      ipAddress: "203.0.113.7",
    };

    expect(ZResponseMeta.parse(meta)).toStrictEqual(meta);
  });

  test("still accepts a legacy `{ source, url }` meta", () => {
    // The whole no-migration story. Every response collected before this shipped carries only what
    // was captured then, and must keep validating unchanged — there is nothing to backfill, because
    // the values only ever existed in a browser that has long since closed.
    expect(ZResponseMeta.parse({ source: "link", url: "https://example.com/old" })).toStrictEqual({
      source: "link",
      url: "https://example.com/old",
    });
  });

  test("accepts an entirely empty meta", () => {
    expect(ZResponseMeta.parse({})).toStrictEqual({});
  });

  test("rejects a screen dimension sent as a string", () => {
    // The four dimensions are numbers so logic can compare them arithmetically; a digit string would
    // compare lexicographically ("900" > "1280") and quietly give the wrong branch.
    expect(ZResponseMeta.safeParse({ viewportWidth: "1280" }).success).toBe(false);
  });
});

describe("ZResponseInput.meta", () => {
  test("parses the auto-captured keys instead of stripping them at the boundary", () => {
    const parsed = ZResponseInput.parse({
      workspaceId: "clx0000000000000000000w1",
      surveyId: "clx0000000000000000000s2",
      finished: false,
      data: {},
      meta: fullAutoCapturedMeta,
    });

    expect(parsed.meta).toStrictEqual(fullAutoCapturedMeta);
  });

  test("drops keys nobody declared", () => {
    const parsed = ZResponseInput.parse({
      workspaceId: "clx0000000000000000000w1",
      surveyId: "clx0000000000000000000s2",
      finished: false,
      data: {},
      meta: { pagePath: "/checkout", sessionCookie: "s3cr3t", visitorType: "returning" },
    });

    expect(parsed.meta).toStrictEqual({ pagePath: "/checkout" });
  });

  test("drops an openedByCreativeId that isn't text instead of refusing the response", () => {
    // The ingest routes keep the attribution only after checking it; a malformed one from any client
    // must cost the attribution, never the answer.
    const parsed = ZResponseInput.safeParse({
      workspaceId: "clx0000000000000000000w1",
      surveyId: "clx0000000000000000000s2",
      finished: false,
      data: {},
      meta: { pagePath: "/checkout", openedByCreativeId: 42 },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.meta?.pagePath).toBe("/checkout");
    expect(parsed.data?.meta?.openedByCreativeId).toBeUndefined();
  });
});

describe("ZResponseUpdate.meta", () => {
  test("carries the auto-captured keys from the renderer into the queue", () => {
    const parsed = ZResponseUpdate.parse({
      finished: true,
      data: {},
      meta: { ...fullAutoCapturedMeta, url: "https://shop.example.com/checkout", source: "app" },
    });

    expect(parsed.meta).toMatchObject(fullAutoCapturedMeta);
  });

  test("strips the server-derived keys a renderer has no business claiming", () => {
    // `userAgent` and `ipAddress` are derived from the request by the ingest routes. A client
    // asserting them would be asserting something it cannot know.
    const parsed = ZResponseUpdate.parse({
      finished: true,
      data: {},
      meta: {
        pagePath: "/checkout",
        ipAddress: "203.0.113.7",
        userAgent: { browser: "Chrome" },
      },
    });

    expect(parsed.meta).toStrictEqual({ pagePath: "/checkout" });
  });

  test("keeps `country`: the host may set it, and the ingest routes check it", () => {
    // `?country=` or `setEmbeddedData({ country })`, carried as `meta.country`. The routes keep only a
    // two-letter code and otherwise fall back to the CDN header (`resolveResponseCountry`).
    const parsed = ZResponseUpdate.parse({ finished: true, data: {}, meta: { country: "DE" } });

    expect(parsed.meta).toStrictEqual({ country: "DE" });
  });
});

describe("variables: a true/false field set by Set value (ENG-6973)", () => {
  const variables = { qualified00000000000001: true, rejected000000000000001: false };

  test("the client create and update inputs keep real booleans", () => {
    const created = ZClientResponseInput.parse({
      workspaceId: "clx0000000000000000000w1",
      surveyId: "clx0000000000000000000s2",
      finished: false,
      data: {},
      variables,
    });
    const updated = ZClientResponseUpdateInput.parse({ finished: false, data: {}, variables });

    expect(created.variables).toStrictEqual(variables);
    expect(updated.variables).toStrictEqual(variables);
  });

  test("the stored response keeps them, and still refuses a value of another shape", () => {
    expect(ZResponseUpdate.parse({ finished: true, data: {}, variables }).variables).toStrictEqual(variables);
    expect(
      ZClientResponseUpdateInput.safeParse({ finished: false, data: {}, variables: { a: null } }).success
    ).toBe(false);
  });
});

describe("variables: a date field set by now() (ENG-6935)", () => {
  // The renderer stores now() as a full UTC timestamp. No boundary may read a date variable as a
  // calendar day and refuse or cut the time off.
  const variables = { checkedinat0000000000001: "2026-11-04T10:12:30.000Z" };

  test("the client create and update inputs keep the timestamp as sent", () => {
    const created = ZClientResponseInput.parse({
      workspaceId: "clx0000000000000000000w1",
      surveyId: "clx0000000000000000000s2",
      finished: false,
      data: {},
      variables,
    });
    const updated = ZClientResponseUpdateInput.parse({ finished: false, data: {}, variables });

    expect(created.variables).toStrictEqual(variables);
    expect(updated.variables).toStrictEqual(variables);
  });

  test("the stored response keeps it too", () => {
    expect(ZResponseUpdate.parse({ finished: true, data: {}, variables }).variables).toStrictEqual(variables);
  });
});

describe("pickAutoCapturedResponseMeta", () => {
  test("keeps exactly the auto-captured keys and nothing else", () => {
    // This is what the two client ingest routes spread into their rebuilt `meta`. If it ever let a
    // server-derived key through, a public caller could set its own `country` or `ipAddress`.
    expect(
      pickAutoCapturedResponseMeta({
        ...fullAutoCapturedMeta,
        source: "app",
        url: "https://shop.example.com/checkout",
        country: "XX",
        ipAddress: "203.0.113.7",
        userAgent: { browser: "Chrome", os: "macOS", device: "desktop" },
        action: "Clicked Checkout",
      })
    ).toStrictEqual(fullAutoCapturedMeta);
  });

  test("returns an empty object for a response that captured nothing", () => {
    expect(pickAutoCapturedResponseMeta(undefined)).toStrictEqual({});
    expect(pickAutoCapturedResponseMeta({})).toStrictEqual({});
  });

  test("omits absent keys rather than emitting them as undefined", () => {
    // Spread into the route's `meta` literal, an explicit `pagePath: undefined` would still create
    // the key and land in the JSON column as a null.
    const picked = pickAutoCapturedResponseMeta({ pagePath: "/checkout" });

    expect(Object.keys(picked)).toStrictEqual(["pagePath"]);
  });
});

describe("ZResponseFilterCriteria.data", () => {
  const parse = (value: unknown) => ZResponseFilterCriteria.safeParse({ data: { is_pro: value } });

  test.each(["equals", "notEquals"] as const)("rejects a jsonb boolean under %s", (op) => {
    expect(parse({ op, value: true }).success).toBe(false);
    expect(parse({ op, value: "true" }).success).toBe(true);
  });
});

describe("ZResponseFilterCriteriaFromJson", () => {
  const min = new Date("2026-11-06T00:00:00.000Z");
  const max = new Date("2026-11-10T23:59:59.999Z");
  const overJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

  test("takes back the Created at range a JSON round trip turned into ISO text", () => {
    const filter = { finished: true, createdAt: { min, max } };

    expect(ZResponseFilterCriteria.safeParse(overJson(filter)).success).toBe(false);
    expect(ZResponseFilterCriteriaFromJson.parse(overJson(filter))).toEqual(filter);
  });

  test("keeps a one-sided range one-sided", () => {
    expect(ZResponseFilterCriteriaFromJson.parse(overJson({ createdAt: { min } }))).toEqual({
      createdAt: { min },
    });
    expect(ZResponseFilterCriteriaFromJson.parse(overJson({ createdAt: { max } }))).toEqual({
      createdAt: { max },
    });
  });

  test("still takes Dates, and a filter without a range, unchanged", () => {
    expect(ZResponseFilterCriteriaFromJson.parse({ createdAt: { min, max } })).toEqual({
      createdAt: { min, max },
    });
    expect(ZResponseFilterCriteriaFromJson.parse({ finished: false })).toEqual({ finished: false });
  });

  test("refuses a bound that is not a date", () => {
    expect(ZResponseFilterCriteriaFromJson.safeParse({ createdAt: { min: "not a date" } }).success).toBe(
      false
    );
    expect(ZResponseFilterCriteriaFromJson.safeParse({ createdAt: { max: 42 } }).success).toBe(false);
    expect(ZResponseFilterCriteriaFromJson.safeParse({ createdAt: "2026-11-06" }).success).toBe(false);
    expect(ZResponseFilterCriteriaFromJson.safeParse({ createdAt: [] }).success).toBe(false);
    expect(
      ZResponseFilterCriteriaFromJson.safeParse({ createdAt: ["2026-11-06T00:00:00.000Z"] }).success
    ).toBe(false);
  });
});

describe("ZResponseFilterCriteria.statuses", () => {
  const parse = (statuses: unknown) => ZResponseFilterCriteria.safeParse({ statuses });

  test("takes no more statuses than the quick filter offers", () => {
    expect(parse(["complete", "lowQuality"]).success).toBe(true);
    expect(parse(["complete", "partial", "lowQuality"]).success).toBe(true);
    expect(parse(["complete", "partial", "lowQuality", "complete"]).success).toBe(false);
  });

  test("rejects a status the quick filter does not offer", () => {
    expect(parse(["complete", "archived"]).success).toBe(false);
  });
});
