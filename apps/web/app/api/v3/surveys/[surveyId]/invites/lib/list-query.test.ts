import { describe, expect, test, vi } from "vitest";
import { CURSOR_VERSION, encodeKeysetCursor } from "@/app/api/v3/lib/keyset-cursor";
import { SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX } from "@/modules/survey-invites/lib/limits";
import { SURVEY_INVITES_CURSOR_KIND, parseV3SurveyInvitesListQuery } from "./list-query";

/**
 * `vitestSetup.ts` mocks `createHash` to return one literal for every input, which would make every filter
 * fingerprint the same and the cursor-binding tests below pass whatever the parser did. Restored, as
 * `keyset-cursor.test.ts` does.
 */
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

const SURVEY_ID = "clsurvey0000000000000000a";
const CONTACT_ID = "clcontact000000000000000a";
const WORKFLOW_ID = "clworkflow00000000000000a";
const DISTRIBUTION_ID = "cldistribution00000000000";

const parse = (query: string | [string, string][]) =>
  parseV3SurveyInvitesListQuery(SURVEY_ID, new URLSearchParams(query));

const parseOk = (query: string | [string, string][]) => {
  const result = parse(query);
  if (!result.ok) throw new Error(`expected the query to parse: ${JSON.stringify(result.invalidParams)}`);
  return result.query;
};

const cursorFor = (query: string, overrides: Partial<{ kind: string; sortBy: string }> = {}) => {
  const { fingerprint, sortBy } = parseOk(query);
  return encodeKeysetCursor({
    version: CURSOR_VERSION,
    kind: SURVEY_INVITES_CURSOR_KIND,
    sortBy,
    fp: fingerprint,
    value: "2026-03-01T10:00:00.000Z",
    id: "clinvite00000000000000000",
    ...overrides,
  });
};

describe("parseV3SurveyInvitesListQuery", () => {
  test("an empty query lists the survey's invites newest first, 50 per page, without a total", () => {
    expect(parseOk("")).toEqual({
      filter: expect.objectContaining({ surveyId: SURVEY_ID }),
      limit: 50,
      sortBy: "-createdAt",
      after: null,
      includeTotalCount: false,
      fingerprint: expect.any(String),
    });
  });

  test("reads every filter, the sort, the page size and the total flag", () => {
    const query = parseOk([
      ["filter[status][in]", "opened,started"],
      ["filter[status][in]", "opened"],
      ["filter[externalReference][in]", "crm-1"],
      ["filter[externalReference][in]", "crm-2"],
      ["distributionId", DISTRIBUTION_ID],
      ["contactId", CONTACT_ID],
      ["workflowId", WORKFLOW_ID],
      ["filter[createdAt][gte]", "2026-01-01T00:00:00Z"],
      ["filter[createdAt][lt]", "2026-02-01T00:00:00+01:00"],
      ["sortBy", "createdAt"],
      ["limit", "10"],
      ["includeTotalCount", "true"],
    ]);

    expect(query.filter).toEqual({
      surveyId: SURVEY_ID,
      statuses: ["opened", "started"],
      externalReferences: ["crm-1", "crm-2"],
      distributionId: DISTRIBUTION_ID,
      contactId: CONTACT_ID,
      workflowId: WORKFLOW_ID,
      createdAtGte: new Date("2026-01-01T00:00:00Z"),
      createdAtGt: undefined,
      createdAtLte: undefined,
      createdAtLt: new Date("2026-01-31T23:00:00Z"),
    });
    expect(query).toMatchObject({ sortBy: "createdAt", limit: 10, includeTotalCount: true });
  });

  test("never splits an external reference on its comma, and drops repeats", () => {
    const query = parseOk([
      ["filter[externalReference][in]", "Doe, Jane"],
      ["filter[externalReference][in]", "Doe, Jane"],
    ]);

    expect(query.filter.externalReferences).toEqual(["Doe, Jane"]);
  });

  test("answers 400 naming a query parameter the endpoint doesn't take", () => {
    expect(parse("limit=5&workspaceId=ws_1&filter[status]=opened")).toEqual({
      ok: false,
      status: 400,
      invalidParams: [
        expect.objectContaining({ name: "workspaceId", code: "unsupported_field" }),
        expect.objectContaining({ name: "filter[status]", code: "unsupported_field" }),
      ],
    });
  });

  test(`answers 422 for more than ${SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX} distinct external references`, () => {
    const references = (count: number) =>
      Array.from({ length: count }, (_, i): [string, string] => [
        "filter[externalReference][in]",
        `ref-${i}`,
      ]);

    expect(parse(references(SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX + 1))).toEqual({
      ok: false,
      status: 422,
      invalidParams: [
        expect.objectContaining({ name: "filter[externalReference][in]", code: "limit_exceeded" }),
      ],
    });
    // Repeats don't count against the limit.
    expect(
      parse([
        ...references(SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX),
        ["filter[externalReference][in]", "ref-0"],
      ]).ok
    ).toBe(true);
  });

  test.each([
    ["limit=0", "limit"],
    ["limit=251", "limit"],
    ["limit=ten", "limit"],
    ["filter[status][in]=pending", "filter[status][in].0"],
    ["distributionId=not-a-cuid", "distributionId"],
    ["contactId=not-a-cuid", "contactId"],
    ["workflowId=not-a-cuid", "workflowId"],
    ["filter[createdAt][gte]=yesterday", "filter[createdAt][gte]"],
    ["filter[createdAt][lte]=2026-01-01", "filter[createdAt][lte]"],
    ["sortBy=updatedAt", "sortBy"],
    ["includeTotalCount=yes", "includeTotalCount"],
  ])("answers 400 naming the parameter for %s", (query, name) => {
    const result = parse(query);

    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(!result.ok && result.invalidParams.map((param) => param.name)).toContain(name);
  });

  test("answers 400 for both forms of one creation-time bound, or a lower bound after the upper one", () => {
    expect(
      parse("filter[createdAt][gte]=2026-01-01T00:00:00Z&filter[createdAt][gt]=2026-01-01T00:00:00Z")
    ).toEqual({
      ok: false,
      status: 400,
      invalidParams: [expect.objectContaining({ name: "filter[createdAt][gt]" })],
    });
    expect(
      parse("filter[createdAt][gt]=2026-02-01T00:00:00Z&filter[createdAt][lte]=2026-01-01T00:00:00Z")
    ).toEqual({
      ok: false,
      status: 400,
      invalidParams: [expect.objectContaining({ name: "filter[createdAt][gt]" })],
    });
  });

  test("the same filters in another order have the same fingerprint; another filter has a different one", () => {
    const a = parseOk("filter[status][in]=opened,created&contactId=" + CONTACT_ID).fingerprint;
    const b = parseOk(
      "contactId=" + CONTACT_ID + "&filter[status][in]=created&filter[status][in]=opened"
    ).fingerprint;
    const c = parseOk("filter[status][in]=opened").fingerprint;

    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  test("a cursor issued for the same filters and sort continues after its row", () => {
    const query = "filter[status][in]=opened&sortBy=createdAt";

    expect(parseOk(`${query}&cursor=${cursorFor(query)}`).after).toEqual({
      createdAt: new Date("2026-03-01T10:00:00.000Z"),
      id: "clinvite00000000000000000",
    });
  });

  test.each([
    ["for another filter", () => cursorFor("filter[status][in]=revoked"), "different filter set"],
    ["for another sort", () => cursorFor("sortBy=createdAt"), "sort order"],
    ["for another collection", () => cursorFor("", { kind: "responses" }), "invalid"],
    ["that isn't a cursor", () => "not-a-cursor", "invalid"],
  ])("answers 400 on cursor for a cursor issued %s", (_, cursor, reason) => {
    const result = parse(`cursor=${cursor()}`);

    expect(result).toEqual({
      ok: false,
      status: 400,
      invalidParams: [{ name: "cursor", reason: expect.stringContaining(reason) }],
    });
  });
});
