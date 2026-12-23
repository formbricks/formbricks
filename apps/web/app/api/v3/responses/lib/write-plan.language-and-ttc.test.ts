import { describe, expect, test, vi } from "vitest";
import { normalizeV3Ttc, resolveV3WriteLanguage, totalStoredV3Ttc, validateV3EndingId } from "./write-plan";

vi.mock("server-only", () => ({}));

describe("resolveV3WriteLanguage", () => {
  const languages = [
    { default: true, enabled: true, language: { code: "en" } },
    { default: false, enabled: true, language: { code: "de" } },
    { default: false, enabled: false, language: { code: "fr" } },
  ];

  test.each([
    [null, null],
    [undefined, null],
    ["default", "default"],
  ])("%s resolves to %s", (input, expected) => {
    const resolved = resolveV3WriteLanguage(languages, input);
    expect(resolved).toEqual({ ok: true, code: expected });
  });

  /**
   * The defect this function exists for. `normalizeResponseLanguage` expands `de` to `de-DE`, which
   * no longer matches the survey's declared `de`, so the read falls back to the default and every
   * label on a German response comes back in English. Storing the survey's own code is what closes
   * that gap — validated value in, same value stored.
   */
  test("the survey's declared code is returned, not a canonicalized form of the caller's", () => {
    expect(resolveV3WriteLanguage(languages, "de")).toEqual({ ok: true, code: "de" });
  });

  test("a case variant still resolves to the survey's own casing", () => {
    expect(resolveV3WriteLanguage(languages, "DE")).toEqual({ ok: true, code: "de" });
  });

  /**
   * The realistic shape, and the one that caught a real divergence. A survey's language rows are
   * canonicalized when created, so a real survey declares `de-DE` while callers send `de`. v1 and v2
   * accept that because they canonicalize the caller's value; comparing raw strings made v3 answer
   * 422 for a payload the other two take. Matching is canonical; storing is still verbatim.
   */
  test("a bare code matches a survey that declares the canonical one, and stores the survey's", () => {
    const canonical = [
      { default: true, enabled: true, language: { code: "en-US" } },
      { default: false, enabled: true, language: { code: "de-DE" } },
    ];

    expect(resolveV3WriteLanguage(canonical, "de")).toEqual({ ok: true, code: "de-DE" });
    expect(resolveV3WriteLanguage(canonical, "de-DE")).toEqual({ ok: true, code: "de-DE" });
    expect(resolveV3WriteLanguage(canonical, "DE-de")).toEqual({ ok: true, code: "de-DE" });
  });

  /** And the reverse: a legacy survey declaring the bare code still takes a canonical payload. */
  test("a canonical code matches a survey that declares the bare one", () => {
    expect(resolveV3WriteLanguage(languages, "de-DE")).toEqual({ ok: true, code: "de" });
  });

  /** Canonical matching must not smuggle a language the survey never declared. */
  test("canonicalization does not widen the accepted set", () => {
    const canonical = [{ default: true, enabled: true, language: { code: "en-US" } }];

    expect(resolveV3WriteLanguage(canonical, "de").ok).toBe(false);
    expect(resolveV3WriteLanguage(canonical, "de-DE").ok).toBe(false);
  });

  test("a language the survey does not declare is refused", () => {
    const resolved = resolveV3WriteLanguage(languages, "es");
    expect(resolved.ok).toBe(false);
    expect(resolved.ok === false && resolved.issue).toMatchObject({
      name: "language",
      referenceType: "language",
    });
  });

  test("a disabled language is refused — enabled is exactly the question a new write asks", () => {
    expect(resolveV3WriteLanguage(languages, "fr").ok).toBe(false);
  });
});

describe("validateV3EndingId", () => {
  const endings = [{ id: "cmp1", type: "endScreen" }];

  test.each([null, undefined, "cmp1"])("%s is accepted", (endingId) => {
    expect(validateV3EndingId(endings, endingId)).toBeNull();
  });

  test("an ending from another survey is refused and names the id", () => {
    expect(validateV3EndingId(endings, "cmp-other")).toMatchObject({
      name: "endingId",
      referenceType: "ending",
      missingId: "cmp-other",
    });
  });
});

describe("normalizeV3Ttc", () => {
  /**
   * `_total` is derived, so a caller-supplied one would both contradict the sum of its own buckets
   * and be added into the total a second time by `calculateTtcTotal`.
   */
  test("a caller-supplied _total is dropped and recomputed on finish", () => {
    expect(normalizeV3Ttc({ q1: 1000, q2: 500, _total: 999_999 }, true)).toEqual({
      q1: 1000,
      q2: 500,
      _total: 1500,
    });
  });

  test("an unfinished response carries no total at all", () => {
    expect(normalizeV3Ttc({ q1: 1000 }, false)).toEqual({ q1: 1000 });
  });

  /** Client telemetry is clamped, never rejected: a laptop that slept mid-survey must not cost a response. */
  test.each([
    [-5, 0],
    [86_400_001, 86_400_000],
  ])("%d is clamped to %d", (input, expected) => {
    expect(normalizeV3Ttc({ q1: input }, false)).toEqual({ q1: expected });
  });

  /**
   * Every other write path stores `{}` for a missing map. Totalling an absent one publishes a
   * `durationSeconds` of zero, which reads as "answered instantly" rather than "not measured".
   */
  test("an omitted ttc stores {} even on a finished response", () => {
    expect(normalizeV3Ttc(undefined, true)).toEqual({});
    expect(normalizeV3Ttc(undefined, false)).toEqual({});
  });

  /** A supplied-but-empty map is still totalled, because that is what the other paths do with it. */
  test("a supplied empty ttc is totalled on finish", () => {
    expect(normalizeV3Ttc({}, true)).toEqual({ _total: 0 });
  });
});

describe("totalStoredV3Ttc", () => {
  /**
   * Stored buckets reach `clampTtcBuckets` without passing through Zod, so unlike a caller-supplied
   * `ttc` they can genuinely carry `__proto__` — and losing one silently changes a response's timing
   * total on the next write.
   */
  test("a stored `__proto__` bucket survives the read-back", () => {
    const total = totalStoredV3Ttc(JSON.parse(String.raw`{"q1":500,"__proto__":1200}`));

    expect(Object.keys(total)).toContain("__proto__");
    expect(JSON.parse(JSON.stringify(total))["__proto__"]).toBe(1200);
  });

  /**
   * The gap a patch leaves otherwise: `ttc` is create-only for a caller, but `_total` is derived, and
   * the shared update service computes it on any write that finishes a response. Without this a
   * response created partial and finished through PATCH reports no duration at all.
   */
  test("totals the stored buckets, ignoring any stored _total", () => {
    expect(totalStoredV3Ttc({ q1: 1000, nps: 500, _total: 999_999 })).toEqual({
      q1: 1000,
      nps: 500,
      _total: 1500,
    });
  });

  /**
   * `{}` is the common case, not an edge one: `Response.ttc` is `Json @default("{}")`, so every
   * response created without `ttc` stores a truthy empty object. This used to assert `{_total: 0}`,
   * which pinned the bug — `POST {finished:false}` with no `ttc` then `PATCH {finished:true}` reported
   * a `durationSeconds` of zero, i.e. "answered instantly" rather than "not measured".
   */
  test("a response with no stored timings stays unmeasured rather than totalling to zero", () => {
    expect(totalStoredV3Ttc(undefined)).toEqual({});
    expect(totalStoredV3Ttc({})).toEqual({});
    // Only `_total` and nothing to total: still no measurement.
    expect(totalStoredV3Ttc({ _total: 0 })).toEqual({});
    // Non-numeric buckets are dropped, so this is the same "nothing was measured" case.
    expect(totalStoredV3Ttc({ junk: "x" })).toEqual({});
  });

  test("non-numeric stored buckets are ignored rather than poisoning the sum", () => {
    expect(totalStoredV3Ttc({ q1: 1000, junk: "x" })).toEqual({ q1: 1000, _total: 1000 });
  });
});
