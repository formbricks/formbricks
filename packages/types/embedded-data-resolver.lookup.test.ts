import { makeField } from "./__mocks__/embedded-data-resolver-fixtures";
import { describe, expect, test, vi } from "vitest";
import {
  RESERVED_FIELD_CATALOG,
  type TClientEmbeddedValueResponse,
  type TLinkedEmbeddedField,
  type TReservedFieldCatalogEntry,
  type TServerReservedFieldCatalogEntry,
  buildEmbeddedLookup,
  dropShadowedReservedEntries,
  isEndingReadableEntry,
  listEndingReservedEntries,
  listMidSurveyReservedEntries,
  listShadowingNames,
  mergeReservedValues,
  projectClientReservedValues,
  projectEndingReservedValues,
  projectIngestedDefaults,
} from "./embedded-data-resolver";

describe("mergeReservedValues", () => {
  test("reserved values fill keys the response does not have", () => {
    expect(mergeReservedValues({ country: "DE", url: "https://x.test" }, { q1: "answer" })).toStrictEqual({
      country: "DE",
      url: "https://x.test",
      q1: "answer",
    });
  });

  test("THE GRANDFATHER RULE: response data wins on a colliding key", () => {
    // Flip the two spreads in `mergeReservedValues` and this goes red. A survey stored today may
    // legitimately declare a hidden field named `country`; its value lives in `response.data` and
    // must keep resolving from there forever.
    expect(mergeReservedValues({ country: "DE" }, { country: "Declared answer" })).toStrictEqual({
      country: "Declared answer",
    });
  });

  test("a declared key wins even when its value is empty or zero", () => {
    // Falsy is still an answer — a `??`-style merge would wrongly fall through to the reserved value.
    expect(mergeReservedValues({ country: "DE" }, { country: "" })).toStrictEqual({ country: "" });
    expect(mergeReservedValues({ durationSeconds: 42 }, { durationSeconds: 0 })).toStrictEqual({
      durationSeconds: 0,
    });
  });

  test("neither input is mutated", () => {
    const reserved = { country: "DE" };
    const responseData = { q1: "answer" };

    mergeReservedValues(reserved, responseData);

    expect(reserved).toStrictEqual({ country: "DE" });
    expect(responseData).toStrictEqual({ q1: "answer" });
  });
});

describe("dropShadowedReservedEntries", () => {
  const names = (declared: string[]): string[] =>
    dropShadowedReservedEntries(RESERVED_FIELD_CATALOG, declared).map((entry) => entry.name);

  test("THE GRANDFATHER RULE, first half: a declared name removes the entry outright", () => {
    // The point of ENG-2538. `mergeReservedValues` only demotes a reserved value behind a key that
    // *exists*, so the entry has to be gone from the projection for a declared-but-empty field to
    // win. Asserting absence here, and the consequence — no key in the projected map — below.
    expect(names(["url"])).not.toContain("url");
    expect(names(["url"])).toContain("source");
  });

  test("unlike the picker, it keeps server-derived entries", () => {
    // The only difference between this and `listMidSurveyReservedEntries`, and the reason they are
    // two functions: the server value map needs `country` and `durationSeconds`, the picker must not
    // offer them.
    expect(names([])).toContain("country");
    expect(names([])).toContain("durationSeconds");
    expect(names([])).toStrictEqual(RESERVED_FIELD_CATALOG.map((entry) => entry.name));
  });

  test("shadowing is per name, not a blanket opt-out", () => {
    const offered = names(["url", "country"]);

    expect(offered).not.toContain("url");
    expect(offered).not.toContain("country");
    expect(offered).toContain("timezone");
    expect(offered).toHaveLength(RESERVED_FIELD_CATALOG.length - 2);
  });

  test("matching is case-sensitive, because the read namespace is", () => {
    // `response.data["Country"]` and a reserved `country` are different keys, so a survey holding a
    // legacy `Country` field still resolves the reserved `country` — dropping the entry would lose a
    // value that resolves today. New declarations are refused under any casing by
    // RESERVED_FIELD_NAMES, so this only ever concerns names that predate that guard.
    expect(names(["Country"])).toContain("country");
  });

  test("a name no catalog entry uses changes nothing", () => {
    expect(names(["plan", "some_element_id"])).toStrictEqual(names([]));
  });
});

describe("listShadowingNames", () => {
  const link = (storageKey: string): TLinkedEmbeddedField =>
    ({ field: { name: storageKey }, link: { storageKey } }) as unknown as TLinkedEmbeddedField;

  test("counts declared field storage keys and element ids alike", () => {
    expect(listShadowingNames([link("plan"), link("cm_var_1")], ["q1", "url"])).toStrictEqual([
      "plan",
      "cm_var_1",
      "q1",
      "url",
    ]);
  });

  test("element ids are in the list, which is the easy half to forget", () => {
    // A question with id `url` is absent from `response.data` until it is answered, so without this
    // the reserved read would win for exactly as long as the respondent had not reached it.
    expect(
      dropShadowedReservedEntries(RESERVED_FIELD_CATALOG, listShadowingNames([], ["url"])).map(
        (entry) => entry.name
      )
    ).not.toContain("url");
  });

  test("empty inputs yield an empty list rather than undefined", () => {
    expect(listShadowingNames([], [])).toStrictEqual([]);
  });
});

describe("listMidSurveyReservedEntries", () => {
  const names = (declared: string[]): string[] =>
    listMidSurveyReservedEntries(RESERVED_FIELD_CATALOG, declared).map((entry) => entry.name);

  test("offers only what a browser can resolve mid-survey", () => {
    // Derived from the catalog's own `availability` rather than a literal list, because the catalog
    // grows: ENG-1841 added twelve client entries at once, and a pinned list turns every such
    // addition into a failing test that says nothing about this function. Re-deriving from the data
    // still checks the contract — that `availability` is the only thing consulted, and that no
    // server-derived entry leaks through. Which specific names must never appear is pinned below.
    const clientResolvable = RESERVED_FIELD_CATALOG.filter((entry) => entry.availability !== "server").map(
      (entry) => entry.name
    );

    expect(names([]).sort()).toStrictEqual([...clientResolvable].sort());
  });

  test("every server-derived field named by the ticket is absent", () => {
    // The ticket's own description lists browser/os/deviceType as available during the survey. They
    // are not on this branch: UAParser derives all three from the `user-agent` header in the ingest
    // routes, so the renderer cannot know them. The catalog's `availability` is the authority.
    const offered = names([]);

    for (const serverOnly of [
      "country",
      "ipAddress",
      "browser",
      "os",
      "deviceType",
      "durationSeconds",
      "finished",
      "responseId",
      "startedAt",
      "finishedAt",
    ]) {
      expect(offered).not.toContain(serverOnly);
    }
  });

  test("a declared field of the same name removes the reserved entry from the picker", () => {
    // Otherwise the author sees two identically-named rows with no way to tell them apart, and the
    // reserved one would be a lie: `mergeReservedValues` already resolves that name to the declared
    // field's value.
    expect(names(["url"])).not.toContain("url");
    expect(names(["url"])).toContain("source");
  });

  test("shadowing a server-only name changes nothing, since it was never offered", () => {
    // Stated as "same as declaring nothing", which is the claim, and which no catalog addition breaks.
    expect(names(["country"])).toStrictEqual(names([]));
  });

  test("entries are returned as catalog entries, carrying their dataType", () => {
    const entry = listMidSurveyReservedEntries(RESERVED_FIELD_CATALOG, []).find((e) => e.name === "url");

    expect(entry?.dataType).toBe("string");
    expect(entry?.availability).not.toBe("server");
  });
});

describe("projectIngestedDefaults", () => {
  const surveyWith = (...fields: TLinkedEmbeddedField["field"][]) => ({
    embeddedFields: fields.map((field, index) => ({ field, link: { storageKey: `k${index}` } })),
  });

  test("a field nothing arrived for answers with its default", () => {
    // The regression (ENG-3266 follow-up): ingest never writes `defaultValue`, and nothing read it
    // back, so a recall token rendered its own `fallback:` text and a logic condition read unset.
    const survey = surveyWith(makeField({ dataType: "number", defaultValue: 20 }));

    expect(projectIngestedDefaults(survey, {})).toStrictEqual({ k0: 20 });
  });

  test("a supplied value wins, including the ones that look empty", () => {
    const survey = surveyWith(
      makeField({ dataType: "number", defaultValue: 20 }),
      makeField({ dataType: "string", defaultValue: "fallback" })
    );

    // `0` and `""` are values the respondent supplied; only the caller's merge order can protect
    // them, and it only can if this function leaves their keys out.
    expect(projectIngestedDefaults(survey, { k0: 0, k1: "" })).toStrictEqual({});
  });

  test("a stored value that does not fit the type resolves to the default", () => {
    // What `?pts=name` leaves behind: ingest keeps it verbatim and flags `coercion_failed`, and the
    // survey should show the declared fallback rather than the text that failed to be a number.
    const survey = surveyWith(makeField({ dataType: "number", defaultValue: 20 }));

    expect(projectIngestedDefaults(survey, { k0: "name" })).toStrictEqual({ k0: 20 });
  });

  test("a field with no default contributes no key", () => {
    const survey = surveyWith(makeField({ dataType: "number" }));

    expect(projectIngestedDefaults(survey, {})).toStrictEqual({});
  });

  test("a boolean default is stringified the way ingest stores one", () => {
    // `TResponseData` has no boolean member, and the read seams downstream compare on `"true"`.
    const survey = surveyWith(makeField({ dataType: "boolean", defaultValue: true }));

    expect(projectIngestedDefaults(survey, {})).toStrictEqual({ k0: "true" });
  });

  test("a locked field answers with its default even when storage holds a value", () => {
    // Locking is retroactive: a field locked after its survey collected responses has values that
    // were legitimate when they arrived, and `resolveEmbeddedValue` answers with the default for
    // them. Leaving `locked` to `applyIngestContract` alone would disagree on exactly that survey.
    const survey = surveyWith(makeField({ dataType: "number", defaultValue: 20, locked: true }));

    expect(projectIngestedDefaults(survey, { k0: 99 })).toStrictEqual({ k0: 20 });
  });

  test("computed fields are not this function's business", () => {
    // They are seeded from their own definitions into `variables`, which is a different map.
    const survey = surveyWith(makeField({ source: "computed", dataType: "number", defaultValue: 7 }));

    expect(projectIngestedDefaults(survey, {})).toStrictEqual({});
  });
});

describe("buildEmbeddedLookup", () => {
  const survey = {
    embeddedFields: [
      { field: makeField({ dataType: "number", defaultValue: 20 }), link: { storageKey: "pts" } },
    ],
  };

  test("the response beats the default", () => {
    expect(buildEmbeddedLookup(survey, {}, { pts: 5 })).toStrictEqual({ pts: 5 });
  });

  test("the default answers when the response has nothing", () => {
    expect(buildEmbeddedLookup(survey, {}, {})).toStrictEqual({ pts: 20 });
  });

  test("the response beats a reserved entry of the same name", () => {
    // The layer order this function exists to pin: flipping any pair here is a regression that used
    // to live in two identical spreads inside a component, where nothing could fail on it.
    expect(buildEmbeddedLookup(survey, { url: "reserved" }, { url: "answered", pts: 5 })).toStrictEqual({
      url: "answered",
      pts: 5,
    });
  });

  test("a stored value that does not fit the type loses to the default", () => {
    // What `?pts=name` leaves behind. `projectIngestedDefaults` gets this right on its own, so the
    // only thing that can break it is the merge: the response layer carries the uncoercible value
    // too, and spreading it last puts `"name"` back over the 20 the default just supplied.
    expect(buildEmbeddedLookup(survey, {}, { pts: "name" })).toStrictEqual({ pts: 20 });
  });

  test("a supplied value its own type accepts is an answer, falsy ones included", () => {
    // The falsy cases the last spread must not overwrite — and they are per type, not universal:
    // `0` is a number, `""` is a string, and each coerces under its own field, so neither emits a
    // default. An `""` under a *number* field is not this case: it does not coerce, and the resolver
    // answers with the default for it, which is what the row above pins.
    const text = {
      embeddedFields: [{ field: makeField({ defaultValue: "fallback" }), link: { storageKey: "who" } }],
    };

    expect(buildEmbeddedLookup(survey, { pts: 7 }, { pts: 0 })).toStrictEqual({ pts: 0 });
    expect(buildEmbeddedLookup(text, {}, { who: "" })).toStrictEqual({ who: "" });
  });
});

describe("projectEndingReservedValues", () => {
  const atEnding: TClientEmbeddedValueResponse = {
    surveyId: "clx0000000000000000000s2",
    language: "de",
    data: {},
    variables: {},
    ttc: {},
    meta: { source: "link", url: "https://example.com/pricing" },
  };
  const ACKED_ID = "clx0000000000000000000r9";

  test("recalls the acknowledged response id alongside the mid-survey values", () => {
    expect(projectEndingReservedValues(RESERVED_FIELD_CATALOG, atEnding, ACKED_ID)).toStrictEqual({
      source: "link",
      url: "https://example.com/pricing",
      language: "de",
      responseId: ACKED_ID,
    });
  });

  test.each([null, undefined])(
    "emits no responseId key while the id is unknown (%s), so recall uses the fallback",
    (unknown) => {
      // Slow network or offline: the ending must render (and the redirect fire) at once with the
      // author's fallback. A key holding "" would be recalled as an empty answer instead.
      const projected = projectEndingReservedValues(RESERVED_FIELD_CATALOG, atEnding, unknown);

      expect(projected).not.toHaveProperty("responseId");
      expect(projected).toStrictEqual(projectClientReservedValues(RESERVED_FIELD_CATALOG, atEnding));
    }
  );

  test("reads through readOnEnding and never invokes a server accessor", () => {
    // The full server accessor reads a persisted response this side does not have; only the
    // ending accessor, fed the acknowledged id, may run.
    const read = vi.fn<TServerReservedFieldCatalogEntry["read"]>(() => "server value");
    const readOnEnding = vi.fn<NonNullable<TServerReservedFieldCatalogEntry["readOnEnding"]>>((r) => r.id);
    const plainServerRead = vi.fn<TServerReservedFieldCatalogEntry["read"]>(() => "never");

    const projected = projectEndingReservedValues(
      [
        {
          name: "acked",
          dataType: "string",
          availability: "server",
          privacy: "keep",
          display: "none",
          capturedWhen: { kind: "always" },
          read,
          readOnEnding,
        },
        {
          name: "server_only",
          dataType: "string",
          availability: "server",
          privacy: "keep",
          display: "none",
          capturedWhen: { kind: "always" },
          read: plainServerRead,
        },
      ],
      atEnding,
      ACKED_ID
    );

    expect(projected).toStrictEqual({ acked: ACKED_ID });
    expect(read).not.toHaveBeenCalled();
    expect(plainServerRead).not.toHaveBeenCalled();
  });

  test("a declared field named responseId keeps owning the name on an ending", () => {
    // How the renderer composes it: entries are shadow-filtered first, then merged under the
    // response. The declared field wins whether it holds a value or was left empty.
    const survey = {
      embeddedFields: [{ field: makeField({}), link: { storageKey: "responseId" } }],
    };
    const entries = dropShadowedReservedEntries(
      RESERVED_FIELD_CATALOG,
      listShadowingNames(survey.embeddedFields, [])
    );
    const reserved = projectEndingReservedValues(entries, atEnding, ACKED_ID);

    expect(buildEmbeddedLookup(survey, reserved, { responseId: "crm-42" }).responseId).toBe("crm-42");
    expect(buildEmbeddedLookup(survey, reserved, {})).not.toHaveProperty("responseId");
  });
});

describe("listEndingReservedEntries", () => {
  const names = (declared: string[]): string[] =>
    listEndingReservedEntries(RESERVED_FIELD_CATALOG, declared).map((entry) => entry.name);

  test("offers Response ID on an ending, on top of everything a mid-survey picker offers", () => {
    // ENG-6864: the response is finished on an ending and the browser holds the server-minted id, so
    // the one thing an ending adds is `responseId`. Everything else must stay the mid-survey set.
    const midSurvey = listMidSurveyReservedEntries(RESERVED_FIELD_CATALOG, []).map((entry) => entry.name);

    expect(names([]).sort()).toStrictEqual([...midSurvey, "responseId"].sort());
  });

  test("an ending recalls only what its picker offers, from one rule", () => {
    // The picker lists entries and the renderer projects values; both apply isEndingReadableEntry,
    // so a server entry gaining readOnEnding shows up in both or neither.
    const custom: TReservedFieldCatalogEntry[] = [
      ...RESERVED_FIELD_CATALOG,
      {
        name: "acked_extra",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
        read: () => "never",
        readOnEnding: () => "extra",
      },
    ];
    const atEnding: TClientEmbeddedValueResponse = {
      surveyId: "clx0000000000000000000s2",
      language: "de",
      data: {},
      variables: {},
      ttc: {},
      meta: { source: "link", url: "https://example.com/pricing" },
    };
    const offered = listEndingReservedEntries(custom, []).map((entry) => entry.name);
    const projected = Object.keys(projectEndingReservedValues(custom, atEnding, "clx0000000000000000000r9"));

    expect(offered).toContain("acked_extra");
    expect(projected).toContain("acked_extra");
    expect(projected.filter((name) => !offered.includes(name))).toStrictEqual([]);
    expect(custom.filter(isEndingReadableEntry).map((entry) => entry.name)).toStrictEqual(offered);
  });

  test("keeps every other server-derived field out, surveyId included", () => {
    // `surveyId` is out of scope by decision (nobody asked), and the rest are not known in a browser
    // at all — offering them would recall the fallback forever.
    const offered = names([]);

    for (const serverOnly of [
      "surveyId",
      "country",
      "ipAddress",
      "durationSeconds",
      "finished",
      "startedAt",
    ]) {
      expect(offered).not.toContain(serverOnly);
    }
  });

  test("a declared field named responseId removes the reserved entry", () => {
    // A legacy hidden field called `responseId` already owns the name (RESERVED_FIELD_NAMES stops only
    // new declarations), so the picker must not list a second, reserved `responseId`.
    expect(names(["responseId"])).not.toContain("responseId");
    expect(names(["responseId"])).toContain("url");
  });
});
