import { sparseResponse } from "./__mocks__/embedded-data-resolver-fixtures";
import { describe, expect, test, vi } from "vitest";
import {
  RESERVED_FIELD_CATALOG,
  type TClientEmbeddedValueResponse,
  type TClientReservedFieldCatalogEntry,
  type TEmbeddedValueResponse,
  type TReservedFieldCatalogEntry,
  type TServerReservedFieldCatalogEntry,
  projectClientReservedValues,
  projectReservedValues,
  resolveEmbeddedValue,
} from "./embedded-data-resolver";
import { RESERVED_FIELD_NAMES, WORKFLOW_RESPONSE_VALUE_NAMES } from "./reserved-field-names";

describe("RESERVED_FIELD_CATALOG", () => {
  /** Every Tier-1 location captured — today's ingest shape, with IP capture enabled. */
  const capturedResponse: TEmbeddedValueResponse = {
    id: "clx0000000000000000000r3",
    surveyId: "clx0000000000000000000s2",
    createdAt: new Date("2026-08-01T09:00:00.000Z"),
    updatedAt: new Date("2026-08-01T09:02:30.000Z"),
    finished: true,
    language: "de",
    data: { plan: "premium" },
    variables: {},
    // Milliseconds, and deliberately not a whole number of seconds.
    ttc: { q1: 40_000, q2: 50_400, _total: 90_400 },
    meta: {
      source: "link",
      url: "https://example.com/pricing?utm_source=news&email=a@b.co",
      userAgent: { browser: "Chrome", os: "macOS", device: "desktop" },
      country: "DE",
      action: "Clicked Upgrade",
      ipAddress: "203.0.113.7",
      // Browser-runtime context, snapshotted by the renderer at display time (ENG-1841).
      pagePath: "/pricing",
      pageReferrer: "https://news.example.org/weekly?issue=42",
      utmSource: "news",
      utmMedium: "email",
      utmCampaign: "august-launch",
      utmTerm: "pricing",
      utmContent: "hero-cta",
      screenWidth: 2560,
      screenHeight: 1440,
      viewportWidth: 1280,
      viewportHeight: 800,
      timezone: "Europe/Berlin",
      locale: "de-AT",
    },
  };

  /**
   * A response stored years before this catalog existed: `meta` holds only what was captured then
   * (source + url), there is no `ttc` at all, and no language was selected. The catalog must resolve
   * what is there and report the rest as unset — never throw, and never invent a value.
   */
  const historicalResponse: TEmbeddedValueResponse = {
    id: "clx0000000000000000000r4",
    surveyId: "clx0000000000000000000s2",
    createdAt: new Date("2024-03-04T08:00:00.000Z"),
    updatedAt: new Date("2024-03-04T08:01:00.000Z"),
    finished: true,
    language: null,
    data: { plan: "free" },
    variables: {},
    meta: { source: "link", url: "https://example.com/old" },
  };

  const projectCatalog = (onResponse: TEmbeddedValueResponse) =>
    projectReservedValues(RESERVED_FIELD_CATALOG, onResponse);

  /** The named entry, failing loudly instead of resolving `undefined.read` if it is ever removed. */
  const catalogEntry = (name: string): TReservedFieldCatalogEntry => {
    const entry = RESERVED_FIELD_CATALOG.find((candidate) => candidate.name === name);
    if (!entry) throw new Error(`No reserved catalog entry named ${name}`);
    return entry;
  };

  // ADR 0079: the only fact about a survey invite that travels with its response.
  test("reads the survey invite the response came from, and nothing without one", () => {
    expect(projectCatalog({ ...historicalResponse, inviteId: "clin1234567890123456789012" })).toEqual(
      expect.objectContaining({ inviteId: "clin1234567890123456789012" })
    );
    expect(projectCatalog({ ...historicalResponse, inviteId: null })).not.toHaveProperty("inviteId");
    expect(projectCatalog(historicalResponse)).not.toHaveProperty("inviteId");
  });

  test("reads the creative that opened the survey off its meta, and nothing when none did", () => {
    const opened: TEmbeddedValueResponse = {
      ...historicalResponse,
      meta: { openedByCreativeId: "clh7m1qkx0000qwer1234abcd", openedByCreativeName: "Feedback tab" },
    };

    expect(projectCatalog(opened)).toEqual(
      expect.objectContaining({
        openedByCreativeId: "clh7m1qkx0000qwer1234abcd",
        openedByCreativeName: "Feedback tab",
      })
    );
    expect(projectCatalog(historicalResponse)).not.toHaveProperty("openedByCreativeName");
  });

  test("every entry resolves against a fully captured response", () => {
    // One exact-map assertion rather than fifteen lookups: a missing key is a failed entry, and an
    // extra key is an entry nobody declared in the table above.
    expect(projectCatalog(capturedResponse)).toStrictEqual({
      source: "link",
      // `privacy: "redactQuery"` applied by the projection: the stored meta still holds
      // `?utm_source=news&email=a@b.co`, but a projected value can be recalled into a redirect URL.
      url: "https://example.com/pricing",
      country: "DE",
      action: "Clicked Upgrade",
      browser: "Chrome",
      os: "macOS",
      deviceType: "desktop",
      ipAddress: "203.0.113.7",
      finished: "true",
      language: "de",
      responseId: "clx0000000000000000000r3",
      surveyId: "clx0000000000000000000s2",
      durationSeconds: 90,
      startedAt: "2026-08-01T09:00:00.000Z",
      finishedAt: "2026-08-01T09:02:30.000Z",
      pagePath: "/pricing",
      // `redactQuery` too, for the same reason as `url`: a projected value can be recalled into a
      // redirect URL or an email. The fixture above keeps `?issue=42`, so this asserts the read-side
      // narrowing rather than a capture change.
      pageReferrer: "https://news.example.org/weekly",
      utmSource: "news",
      utmMedium: "email",
      utmCampaign: "august-launch",
      utmTerm: "pricing",
      utmContent: "hero-cta",
      // Numbers stay numbers through the projection — a logic condition compares them arithmetically.
      screenWidth: 2560,
      screenHeight: 1440,
      viewportWidth: 1280,
      viewportHeight: 800,
      timezone: "Europe/Berlin",
      locale: "de-AT",
    });
  });

  test("a redactQuery entry projects without its query string, while storage keeps it", () => {
    // The finding this pins: reserved `url` is interpolable into an ending card's redirect URL and a
    // follow-up email, so projecting the href verbatim forwards whatever the survey link carried —
    // for a link survey that includes the single-use `suToken`, which is a credential.
    const tokenised = {
      ...capturedResponse,
      meta: { ...capturedResponse.meta, url: "https://app.test/s/abc?suToken=secret&lang=de#top" },
    };

    expect(projectCatalog(tokenised).url).toBe("https://app.test/s/abc");
    // Read-side narrowing only — capture is the Anonymize toggle's job, and it is off here.
    expect(tokenised.meta.url).toBe("https://app.test/s/abc?suToken=secret&lang=de#top");
  });

  test("a historical response resolves none of the browser-runtime fields, and does not throw", () => {
    // The migration story for ENG-1841 in one assertion: nothing was backfilled, because the values
    // only ever existed in a browser that has long since closed. Every new entry must therefore
    // report unset on a response collected before the renderer captured them — not "", not 0.
    const projected = projectCatalog(historicalResponse);

    for (const name of [
      "pagePath",
      "pageReferrer",
      "utmSource",
      "utmMedium",
      "utmCampaign",
      "utmTerm",
      "utmContent",
      "screenWidth",
      "screenHeight",
      "viewportWidth",
      "viewportHeight",
      "timezone",
    ]) {
      expect(projected).not.toHaveProperty(name);
    }
  });

  test("resolves what a historical response captured and reports the rest as unset", () => {
    expect(projectCatalog(historicalResponse)).toStrictEqual({
      source: "link",
      url: "https://example.com/old",
      finished: "true",
      responseId: "clx0000000000000000000r4",
      surveyId: "clx0000000000000000000s2",
      startedAt: "2024-03-04T08:00:00.000Z",
      finishedAt: "2024-03-04T08:01:00.000Z",
    });
  });

  test("durationSeconds converts the stored milliseconds to whole seconds", () => {
    // ttc is milliseconds (MAX_RESPONSE_TTC in responses.ts), so a raw read would publish 90400
    // under a field named — and typed — in seconds.
    expect(projectCatalog(capturedResponse).durationSeconds).toBe(90);
  });

  test("durationSeconds is unset on a partial response rather than a duration-so-far", () => {
    // calculateTtcTotal is the only writer of `_total`, and every call site guards it behind
    // `finished ?` — so a partial response has per-element timings and no total. Summing them here
    // would report a duration no other surface agrees with.
    const partialResponse: TEmbeddedValueResponse = {
      ...capturedResponse,
      finished: false,
      ttc: { q1: 40_000, q2: 50_400 },
    };
    const projected = projectCatalog(partialResponse);

    expect("durationSeconds" in projected).toBe(false);
    expect(projected.finished).toBe("false");
  });

  test("startedAt and finishedAt resolve to ISO strings, never Date objects", () => {
    const startedAt = resolveEmbeddedValue({ entry: catalogEntry("startedAt") }, capturedResponse);
    const finishedAt = resolveEmbeddedValue({ entry: catalogEntry("finishedAt") }, capturedResponse);

    expect(startedAt).toBe("2026-08-01T09:00:00.000Z");
    expect(finishedAt).toBe("2026-08-01T09:02:30.000Z");
    // A raw Date reaching the recall/logic maps would render as a locale-dependent string.
    expect(startedAt).not.toBeInstanceOf(Date);
    expect(finishedAt).not.toBeInstanceOf(Date);
  });

  test("finished resolves as a boolean and projects as the string the maps can hold", () => {
    const entry = catalogEntry("finished");

    expect(resolveEmbeddedValue({ entry }, capturedResponse)).toBe(true);
    expect(resolveEmbeddedValue({ entry }, { ...capturedResponse, finished: false })).toBe(false);
    // false is a value, not a gap: it must survive the projection as "false", not vanish.
    expect(projectCatalog({ ...capturedResponse, finished: false }).finished).toBe("false");
  });

  test("no accessor throws on a response where every optional location is absent", () => {
    // The catalog runs over responses nobody curated; an accessor that assumed today's meta shape
    // would take a whole export loop down. sparseResponse is that worst case.
    expect(() => projectCatalog(sparseResponse)).not.toThrow();
    expect(projectCatalog(sparseResponse)).toStrictEqual({
      finished: "false",
      responseId: sparseResponse.id,
      surveyId: sparseResponse.surveyId,
      startedAt: "2026-08-02T12:00:00.000Z",
      finishedAt: "2026-08-02T12:00:00.000Z",
    });
  });

  test("RESERVED_FIELD_NAMES is exactly the catalog's names and the Workflows-only names, lowercased", () => {
    // The blocklist is a hand-written leaf module (it cannot import the catalog without closing an
    // import cycle — see reserved-field-names.ts), so this is the only thing keeping the two in
    // step. A name added to one side and not the other fails here.
    expect([...RESERVED_FIELD_NAMES].sort()).toStrictEqual(
      [...RESERVED_FIELD_CATALOG.map((entry) => entry.name), ...WORKFLOW_RESPONSE_VALUE_NAMES]
        .map((name) => name.toLowerCase())
        .sort()
    );
  });
});

describe("projectClientReservedValues", () => {
  /** What a running survey holds: no `id`, no `createdAt`/`updatedAt`, no final `finished`. */
  const midSurvey: TClientEmbeddedValueResponse = {
    surveyId: "clx0000000000000000000s2",
    language: "de",
    data: { plan: "premium" },
    variables: {},
    ttc: { q1: 40_000 },
    meta: { source: "link", url: "https://example.com/pricing", action: "Clicked Upgrade" },
  };

  test("redacts the query from a mid-survey url, which is the interpolable one", () => {
    // The leak path this closes: an author can put `#recall:url#` in an ending card's redirect URL, so
    // the mid-survey projection is what a third-party host would receive. On a single-use link the
    // href carries `suToken`, a credential, plus whatever prefill params the link was built with.
    const projected = projectClientReservedValues(RESERVED_FIELD_CATALOG, {
      ...midSurvey,
      meta: { ...midSurvey.meta, url: "https://app.test/s/abc?suToken=secret&country=DE" },
    });

    expect(projected.url).toBe("https://app.test/s/abc");
  });

  test("projects only the entries a client can read mid-survey", () => {
    expect(projectClientReservedValues(RESERVED_FIELD_CATALOG, midSurvey)).toStrictEqual({
      source: "link",
      url: "https://example.com/pricing",
      action: "Clicked Upgrade",
      language: "de",
    });
  });

  test("never invokes a server-only accessor", () => {
    // Filtering by availability is not enough on its own: a server accessor invoked against the
    // client slice would read `undefined` and be dropped by coercion anyway, so the output would look
    // identical while the accessor had in fact run. Spies are what distinguish the two.
    const serverRead = vi.fn<TServerReservedFieldCatalogEntry["read"]>(() => "should never be read");
    const clientRead = vi.fn<TClientReservedFieldCatalogEntry["read"]>(() => "link");
    const bothRead = vi.fn<TClientReservedFieldCatalogEntry["read"]>(() => "de");

    const projected = projectClientReservedValues(
      [
        {
          name: "server_only",
          dataType: "string",
          availability: "server",
          privacy: "keep",
          display: "none",
          capturedWhen: { kind: "always" },
          read: serverRead,
        },
        {
          name: "client_only",
          dataType: "string",
          availability: "client",
          privacy: "keep",
          display: "none",
          capturedWhen: { kind: "always" },
          read: clientRead,
        },
        {
          name: "either_side",
          dataType: "string",
          availability: "both",
          privacy: "keep",
          display: "none",
          capturedWhen: { kind: "always" },
          read: bothRead,
        },
      ],
      midSurvey
    );

    expect(projected).toStrictEqual({ client_only: "link", either_side: "de" });
    expect(serverRead).not.toHaveBeenCalled();
    expect(clientRead).toHaveBeenCalledTimes(1);
    expect(bothRead).toHaveBeenCalledTimes(1);
  });

  test("omits a client entry whose value has not been captured yet", () => {
    expect(
      projectClientReservedValues(RESERVED_FIELD_CATALOG, { ...midSurvey, language: null, meta: {} })
    ).toStrictEqual({});
  });
});
