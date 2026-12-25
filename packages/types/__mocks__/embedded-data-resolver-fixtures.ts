import {
  type TEmbeddedValueResponse,
  type TLinkedEmbeddedField,
  type TReservedFieldCatalogEntry,
} from "../embedded-data-resolver";

export const SCORE_VARIABLE_ID = "clx0000000000000000000v1";
export const DUAL_KEY = "clx0000000000000000000v2";

/** A response with every location the read seam can point at populated. */
export const response: TEmbeddedValueResponse = {
  id: "clx0000000000000000000r1",
  surveyId: "clx0000000000000000000s1",
  createdAt: new Date("2026-08-01T09:00:00.000Z"),
  updatedAt: new Date("2026-08-01T09:05:00.000Z"),
  finished: true,
  language: "de",
  data: {
    plan: "premium",
    seats: "25",
    rating: 4,
    zero: "0",
    empty: "",
    opted_in: "TRUE",
    signup_date: "2026-08-06",
    bad_date: "banana",
    bad_number: "abc",
    multi: ["a", "b"],
    matrix: { row1: "col1" },
    [DUAL_KEY]: "from-data",
  },
  variables: {
    [SCORE_VARIABLE_ID]: 42,
    [DUAL_KEY]: "from-variables",
  },
  ttc: { q1: 10_000, _total: 30_000 },
  meta: {
    source: "web",
    url: "https://example.com?plan=premium",
    userAgent: { browser: "Chrome", os: "macOS" },
    country: "DE",
  },
};

/** A response where everything optional is absent — the "nothing was captured" case. */
export const sparseResponse: TEmbeddedValueResponse = {
  id: "clx0000000000000000000r2",
  surveyId: "clx0000000000000000000s1",
  createdAt: new Date("2026-08-02T12:00:00.000Z"),
  updatedAt: new Date("2026-08-02T12:00:00.000Z"),
  finished: false,
  language: null,
  data: {},
  variables: {},
  meta: {},
};

export const makeField = (
  overrides: Partial<TLinkedEmbeddedField["field"]> = {}
): TLinkedEmbeddedField["field"] => ({
  key: null,
  name: "Field",
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  ...overrides,
});

/**
 * Sample catalog entries — synthetic names on purpose, so the mechanism tests keep exercising the
 * seam rather than accidentally re-asserting the production catalog's contents (which
 * `embedded-data-resolver.reserved-catalog.test.ts` covers).
 */
export const countryEntry: TReservedFieldCatalogEntry = {
  name: "country",
  dataType: "string",
  availability: "server",
  privacy: "drop",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.meta.country,
};
export const browserEntry: TReservedFieldCatalogEntry = {
  name: "browser",
  dataType: "string",
  availability: "server",
  privacy: "drop",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.meta.userAgent?.browser,
};
export const totalTimeEntry: TReservedFieldCatalogEntry = {
  name: "total_time",
  dataType: "number",
  availability: "server",
  privacy: "keep",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.ttc?._total,
};
export const languageEntry: TReservedFieldCatalogEntry = {
  name: "response_language",
  dataType: "string",
  availability: "both",
  privacy: "keep",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.language,
};
export const completedEntry: TReservedFieldCatalogEntry = {
  name: "completed",
  dataType: "boolean",
  availability: "server",
  privacy: "keep",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.finished,
};
export const startedAtEntry: TReservedFieldCatalogEntry = {
  name: "started_at",
  dataType: "date",
  availability: "server",
  privacy: "keep",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.createdAt,
};
