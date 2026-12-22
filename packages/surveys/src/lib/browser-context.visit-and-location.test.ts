// @vitest-environment happy-dom
import { ORIGIN, setLocation } from "./__mocks__/browser-context-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createWebSurveyMetaSnapshot, readExplicitCountry, readExplicitLocation } from "./browser-context";

describe("createWebSurveyMetaSnapshot — the visit group", () => {
  const visit = {
    pagesViewed: 4,
    uniquePagesViewed: 3,
    timeOnSite: 125,
    entryReferrer: "https://www.google.com/",
    visitedUrls: ["/", "/plans", "/plans/compare", "/plans"],
    uniquePaths: ["/", "/plans", "/plans/compare"],
  };

  test("adds the visit handed in by the web SDK, with the journey as one string", () => {
    const meta = createWebSurveyMetaSnapshot(true, visit)();

    expect(meta).toMatchObject({
      visitPagesViewed: 4,
      visitUniquePagesViewed: 3,
      visitTimeOnSite: 125,
      visitEntryReferrer: "https://www.google.com/",
      visitUrls: "/ · /plans · /plans/compare · /plans",
    });
  });

  test("keeps 0 seconds on site, and leaves out an empty entry referrer", () => {
    const meta = createWebSurveyMetaSnapshot(true, { ...visit, timeOnSite: 0, entryReferrer: "" })();

    expect(meta.visitTimeOnSite).toBe(0);
    expect(meta).not.toHaveProperty("visitEntryReferrer");
  });

  test("adds no visit field when no visit is handed in", () => {
    const meta = createWebSurveyMetaSnapshot(true)();

    for (const key of [
      "visitPagesViewed",
      "visitUniquePagesViewed",
      "visitTimeOnSite",
      "visitEntryReferrer",
      "visitUrls",
    ]) {
      expect(meta).not.toHaveProperty(key);
    }
  });

  test("drops a malformed visit field instead of breaking the survey", () => {
    // The SDK and this renderer are cached separately, so a visit from another version must not throw.
    const malformed = {
      ...visit,
      visitedUrls: "not a list",
      pagesViewed: Number.NaN,
    } as unknown as Parameters<typeof createWebSurveyMetaSnapshot>[1];

    const meta = createWebSurveyMetaSnapshot(true, malformed)();

    expect(meta).not.toHaveProperty("visitUrls");
    expect(meta).not.toHaveProperty("visitPagesViewed");
    expect(meta.visitTimeOnSite).toBe(125);
  });
});

describe("readExplicitCountry", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  test("takes `country` from the host's bag, upper-cased, in any key casing", () => {
    expect(
      readExplicitCountry({
        hiddenFieldsRecord: { Country: " de " },
        isLinkSurvey: false,
        shadowingNames: [],
      })
    ).toBe("DE");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("reads `?country=` on a link survey's own URL", () => {
    setLocation("/s/abc?country=fr");

    expect(readExplicitCountry({ hiddenFieldsRecord: {}, isLinkSurvey: true, shadowingNames: [] })).toBe(
      "FR"
    );
  });

  test("ignores `?country=` on an app survey: that URL is the customer's page, not a statement", () => {
    setLocation("/shop?country=fr");

    expect(
      readExplicitCountry({ hiddenFieldsRecord: undefined, isLinkSurvey: false, shadowingNames: [] })
    ).toBeUndefined();
  });

  test("the bag beats the URL on a link survey", () => {
    setLocation("/s/abc?country=fr");

    expect(
      readExplicitCountry({ hiddenFieldsRecord: { country: "AT" }, isLinkSurvey: true, shadowingNames: [] })
    ).toBe("AT");
  });

  test("drops anything but a two-letter code, with a warning, so the CDN value still applies", () => {
    expect(
      readExplicitCountry({
        hiddenFieldsRecord: { country: "Germany" },
        isLinkSurvey: false,
        shadowingNames: [],
      })
    ).toBeUndefined();
    expect(
      readExplicitCountry({ hiddenFieldsRecord: { country: 49 }, isLinkSurvey: false, shadowingNames: [] })
    ).toBeUndefined();

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[0][0]).toContain('"Germany" was ignored');
  });

  test("leaves a survey's own `country` field alone: its value is not the respondent's country", () => {
    setLocation("/s/abc?country=fr");
    const args = { hiddenFieldsRecord: { country: "Germany" }, isLinkSurvey: true };

    expect(readExplicitCountry({ ...args, shadowingNames: ["plan", "Country"] })).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("nothing set is no country and no warning", () => {
    setLocation("/s/abc");

    expect(
      readExplicitCountry({ hiddenFieldsRecord: { plan: "pro" }, isLinkSurvey: true, shadowingNames: [] })
    ).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("the snapshot carries the country and freezes it with the rest", () => {
    const getMeta = createWebSurveyMetaSnapshot(true, undefined, "DE");

    expect(getMeta().country).toBe("DE");
    expect(createWebSurveyMetaSnapshot(true)()).not.toHaveProperty("country");
  });
});

describe("readExplicitLocation", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  test("takes the pair from the host's bag, in any key casing, numbers or numeric strings", () => {
    expect(
      readExplicitLocation({
        hiddenFieldsRecord: { Latitude: 38.9, LONGITUDE: "-77.04" },
        isLinkSurvey: false,
        shadowingNames: [],
      })
    ).toEqual({ latitude: 38.9, longitude: -77.04 });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("reads `?latitude=` and `?longitude=` on a link survey's own URL", () => {
    setLocation("/s/abc?latitude=52.52&longitude=13.41");

    expect(readExplicitLocation({ hiddenFieldsRecord: {}, isLinkSurvey: true, shadowingNames: [] })).toEqual({
      latitude: 52.52,
      longitude: 13.41,
    });
  });

  test("ignores the URL on an app survey: that URL is the customer's page", () => {
    setLocation("/map?latitude=52.52&longitude=13.41");

    expect(
      readExplicitLocation({ hiddenFieldsRecord: undefined, isLinkSurvey: false, shadowingNames: [] })
    ).toBeUndefined();
  });

  test("drops half a pair or a value out of range, with a warning, so the CDN pair still applies", () => {
    const read = (hiddenFieldsRecord: Record<string, unknown>) =>
      readExplicitLocation({ hiddenFieldsRecord, isLinkSurvey: false, shadowingNames: [] });

    expect(read({ latitude: 38.9 })).toBeUndefined();
    expect(read({ latitude: 120, longitude: 10 })).toBeUndefined();

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[0][0]).toContain('"latitude" and "longitude" must both be set');
  });

  test("never completes half a bag pair from the URL on a link survey", () => {
    setLocation("/s/abc?longitude=13.41");

    expect(
      readExplicitLocation({ hiddenFieldsRecord: { latitude: 38.9 }, isLinkSurvey: true, shadowingNames: [] })
    ).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test("on a link survey, half a URL pair is dropped with a warning", () => {
    setLocation("/s/abc?latitude=52.52");

    expect(
      readExplicitLocation({ hiddenFieldsRecord: {}, isLinkSurvey: true, shadowingNames: [] })
    ).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test("leaves a survey's own `latitude` or `longitude` field alone", () => {
    const args = { hiddenFieldsRecord: { latitude: 38.9, longitude: -77.04 }, isLinkSurvey: false };

    expect(readExplicitLocation({ ...args, shadowingNames: ["Longitude"] })).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("nothing set is no location and no warning", () => {
    setLocation("/s/abc");

    expect(
      readExplicitLocation({ hiddenFieldsRecord: { plan: "pro" }, isLinkSurvey: true, shadowingNames: [] })
    ).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("the snapshot carries the pair and freezes it with the rest", () => {
    const getMeta = createWebSurveyMetaSnapshot(true, undefined, undefined, {
      latitude: 38.9,
      longitude: -77.04,
    });

    expect(getMeta()).toMatchObject({ latitude: 38.9, longitude: -77.04 });
    expect(createWebSurveyMetaSnapshot(true)()).not.toHaveProperty("latitude");
  });
});

describe("createWebSurveyMetaSnapshot — the visit's landing campaign (ENG-7430)", () => {
  const visit = {
    pagesViewed: 3,
    uniquePagesViewed: 3,
    timeOnSite: 40,
    entryReferrer: "https://www.google.com/",
    visitedUrls: ["/", "/plans", "/plans/compare"],
    uniquePaths: ["/", "/plans", "/plans/compare"],
    utm: { utmSource: "newsletter", utmCampaign: "oe2027" },
  };

  test("records the landing campaign on a later, untagged page, with the current page unchanged", () => {
    setLocation("/plans/compare?ref=nav&source=cta");

    const meta = createWebSurveyMetaSnapshot(true, visit)();

    expect(meta).toMatchObject({
      url: `${ORIGIN}/plans/compare?ref=nav&source=cta`,
      pagePath: "/plans/compare",
      source: "cta",
      utmSource: "newsletter",
      utmCampaign: "oe2027",
    });
    expect(meta).not.toHaveProperty("utmMedium");
    expect(meta).not.toHaveProperty("utmTerm");
    expect(meta).not.toHaveProperty("utmContent");
  });

  test("a page carrying its own UTMs keeps them as a whole set, never mixed with the visit's", () => {
    setLocation("/promo?utm_campaign=winter");

    const meta = createWebSurveyMetaSnapshot(true, visit)();

    expect(meta.utmCampaign).toBe("winter");
    expect(meta).not.toHaveProperty("utmSource");
  });

  test("adds no UTM field when neither the page nor the visit has a campaign", () => {
    const { utm: _utm, ...visitWithoutCampaign } = visit;

    for (const meta of [
      createWebSurveyMetaSnapshot(true, visitWithoutCampaign)(),
      createWebSurveyMetaSnapshot(true)(),
    ]) {
      for (const key of ["utmSource", "utmMedium", "utmCampaign", "utmTerm", "utmContent"]) {
        expect(meta).not.toHaveProperty(key);
      }
    }
  });

  test("keeps the campaign off a runtime whose location is not a host page", () => {
    const meta = createWebSurveyMetaSnapshot(false, visit)();

    expect(meta).not.toHaveProperty("utmCampaign");
    expect(meta).not.toHaveProperty("utmSource");
  });

  test("drops a malformed campaign instead of breaking the survey", () => {
    // The SDK and this renderer are cached separately, so a campaign from another version must not throw.
    for (const utm of [
      "oe2027",
      null,
      { utmCampaign: 42, utmSource: "  ", utmMedium: " cpc " },
    ] as unknown as (typeof visit)["utm"][]) {
      const meta = createWebSurveyMetaSnapshot(true, { ...visit, utm })();

      expect(meta).not.toHaveProperty("utmCampaign");
      expect(meta).not.toHaveProperty("utmSource");
      expect(meta.visitPagesViewed).toBe(3);
    }
    const meta = createWebSurveyMetaSnapshot(true, {
      ...visit,
      utm: { utmMedium: " cpc " },
    })();
    expect(meta.utmMedium).toBe("cpc");
  });

  test("freezes the campaign at display like the rest of the snapshot", () => {
    const getMeta = createWebSurveyMetaSnapshot(true, visit);
    setLocation("/promo?utm_campaign=winter");

    expect(getMeta().utmCampaign).toBe("oe2027");
  });
});
