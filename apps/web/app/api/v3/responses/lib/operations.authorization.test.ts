import {
  mockCount,
  mockGetScoped,
  mockGetSurveys,
  mockGetWorkspaceId,
  mockHydrate,
  mockKeysetPage,
  mockLogInfo,
  mockReadDone,
  mockRefuse,
  mockRequireAccess,
  mockStartRead,
  observations,
  params,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { problemForbidden } from "@/app/api/v3/lib/response";
import {
  countV3ResponsesOperation,
  createV3ResponseFromRawInput,
  getV3Response,
  listV3Responses,
  updateV3ResponseFromRawInput,
} from "./operations";
import { getSurveyForV3Write } from "./write-service";

const WORKSPACE = "clwsaaaaaaaaaaaaaaaaaaaa";
const read = {
  authentication: { apiKeyId: "key_1", workspacePermissions: [] } as never,
  requestId: "req_1",
  instance: "/api/v3/responses",
};
const query = (q: string) => new URLSearchParams(q);

/** A survey and a row thin enough to serialize, so these assert the operation rather than the mapper. */
const SURVEY = {
  id: "clsvaaaaaaaaaaaaaaaaaaaa",
  name: "Survey",
  workspaceId: WORKSPACE,
  updatedAt: new Date("2026-09-01T00:00:00.000Z"),
  blocks: [],
  languages: [],
  embeddedDataLinks: [],
  embeddedFields: [],
};
const ROW = {
  id: "clrsaaaaaaaaaaaaaaaaaaaa",
  surveyId: SURVEY.id,
  createdAt: new Date("2026-09-02T00:00:00.000Z"),
  updatedAt: new Date("2026-09-02T00:00:00.000Z"),
  finished: true,
  endingId: null,
  language: null,
  data: {},
  variables: {},
  ttc: {},
  meta: {},
  displayId: null,
  singleUseId: null,
  contact: null,
  tags: [],
};

describe("the read operations authorize before they read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSurveys.mockResolvedValue(new Map([[SURVEY.id, SURVEY]]));
  });

  test.each([
    ["list", () => listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) })],
    ["count", () => countV3ResponsesOperation({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) })],
  ])("%s returns the access Response and touches no service", async (_label, run) => {
    const denied = problemForbidden("req_1", undefined, "/api/v3/responses");
    mockRequireAccess.mockResolvedValue(denied);

    expect((await run()).status).toBe(403);
    expect(mockKeysetPage).not.toHaveBeenCalled();
    expect(mockCount).not.toHaveBeenCalled();
  });

  /**
   * A bad query must not reach the auth call either — it is a 400 before anything is looked up.
   *
   * The offender is a malformed `limit` rather than a malformed `workspaceId`: `z.cuid2()`
   * constrains the charset but not the length, so a short lowercase string like `nope` parses fine
   * and is refused later, as a 403 against a workspace that does not exist.
   */
  test("an invalid query is refused before authorization", async () => {
    const res = await listV3Responses({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&limit=0`),
    });

    expect(res.status).toBe(400);
    expect(mockRequireAccess).not.toHaveBeenCalled();
  });
});

describe("listV3Responses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetSurveys.mockResolvedValue(new Map([[SURVEY.id, SURVEY]]));
    mockKeysetPage.mockResolvedValue([{ id: ROW.id, createdAt: ROW.createdAt, surveyId: ROW.surveyId }]);
    mockHydrate.mockResolvedValue([ROW]);
  });

  /**
   * All four meta keys are required by the contract, with `null` — not absence — when no total was
   * asked for, so a caller can branch on the value without first checking the key exists.
   */
  test("meta carries all four keys, with nulls when no total was requested", async () => {
    const body = await (
      await listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) })
    ).json();

    expect(Object.keys(body.meta).sort()).toEqual([
      "limit",
      "nextCursor",
      "totalCount",
      "totalCountRelation",
    ]);
    expect(body.meta.totalCount).toBeNull();
    expect(body.meta.totalCountRelation).toBeNull();
    expect(mockCount).not.toHaveBeenCalled();
  });

  /**
   * The minted cursor has to be one this endpoint will accept back. Nothing asserted that: stamping a
   * wrong `fp` into `buildKeysetPage` still produced a plausible token and still returned page one, so
   * every test passed while page two answered 400. Round-tripped rather than decoded, because what
   * matters is that the parser takes it, not what is inside it.
   */
  test("the nextCursor it mints is accepted back on the same query", async () => {
    mockKeysetPage.mockResolvedValue([
      { id: ROW.id, createdAt: ROW.createdAt, surveyId: ROW.surveyId },
      { id: "clrsbbbbbbbbbbbbbbbbbbbb", createdAt: ROW.createdAt, surveyId: ROW.surveyId },
    ]);

    const firstPage = await (
      await listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}&limit=1`) })
    ).json();

    expect(firstPage.meta.nextCursor).toBeTruthy();

    const secondPage = await listV3Responses({
      ...read,
      searchParams: query(
        `workspaceId=${WORKSPACE}&limit=1&cursor=${encodeURIComponent(firstPage.meta.nextCursor)}`
      ),
    });

    expect(secondPage.status).toBe(200);
  });

  test("the total is fetched only when asked for, and reported with its relation", async () => {
    mockCount.mockResolvedValue({ count: 10_000, relation: "gte" });

    const body = await (
      await listV3Responses({
        ...read,
        searchParams: query(`workspaceId=${WORKSPACE}&includeTotalCount=true`),
      })
    ).json();

    expect(body.meta.totalCount).toBe(10_000);
    expect(body.meta.totalCountRelation).toBe("gte");
  });

  /** A response whose survey vanished between the two queries cannot be serialized against one. */
  test("a row whose survey is missing is dropped rather than failing the page", async () => {
    mockGetSurveys.mockResolvedValue(new Map());

    const res = await listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual([]);
  });

  test("every 200 carries the request id and a private, no-store cache directive", async () => {
    const res = await listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) });

    expect(res.headers.get("x-request-id")).toBe("req_1");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("getV3Response", () => {
  const idParams = { ...read, responseId: ROW.id, instance: `/api/v3/responses/${ROW.id}` };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSurveys.mockResolvedValue(new Map([[SURVEY.id, SURVEY]]));
  });

  /**
   * The property the contract rests on: a response that does not exist, one in another workspace and
   * one deleted mid-request must be indistinguishable. Compared as bytes, because two 403s differing
   * by a word are still an oracle.
   */
  test("the three 403 exits are byte-identical", async () => {
    mockGetWorkspaceId.mockResolvedValueOnce(null);
    const missing = await (await getV3Response(idParams)).text();

    mockGetWorkspaceId.mockResolvedValueOnce(WORKSPACE);
    mockRequireAccess.mockResolvedValueOnce(problemForbidden("req_1", undefined, idParams.instance));
    const foreign = await (await getV3Response(idParams)).text();

    mockGetWorkspaceId.mockResolvedValueOnce(WORKSPACE);
    mockRequireAccess.mockResolvedValueOnce({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetScoped.mockResolvedValueOnce(null);
    const raced = await (await getV3Response(idParams)).text();

    expect(missing).toBe(foreign);
    expect(foreign).toBe(raced);
  });

  test("a readable response comes back as a bare data envelope", async () => {
    mockGetWorkspaceId.mockResolvedValue(WORKSPACE);
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetScoped.mockResolvedValue(ROW);

    const res = await getV3Response(idParams);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(Object.keys(body)).toEqual(["data"]);
    expect(body.data.id).toBe(ROW.id);
  });

  /**
   * `id` alone does not distinguish the two serializers — swapping `toResource` for `toListItem` here
   * kept every assertion green while silently dropping the four fields that make this the detail view.
   * Presence is the discriminator, so this asserts the keys rather than their values.
   */
  test("the detail view carries the four fields the list item omits", async () => {
    mockGetWorkspaceId.mockResolvedValue(WORKSPACE);
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetScoped.mockResolvedValue(ROW);

    const body = await (await getV3Response(idParams)).json();

    expect(Object.keys(body.data)).toEqual(
      expect.arrayContaining(["contact", "data", "displayId", "singleUseId"])
    );
  });

  /**
   * The fourth 403 exit, and the one with no byte-identity partner above: the response resolved but
   * its survey was deleted between the two queries. Deleting the guard answers 500 from the
   * serializer instead, which both leaks the race and breaks the contract's single 403.
   */
  test("a survey deleted under an in-flight read is the same 403, not a 500", async () => {
    mockGetWorkspaceId.mockResolvedValue(WORKSPACE);
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetScoped.mockResolvedValue(ROW);
    mockGetSurveys.mockResolvedValue(new Map());

    const res = await getV3Response(idParams);

    expect(res.status).toBe(403);
    expect(await res.text()).toBe(await problemForbidden("req_1", undefined, idParams.instance).text());
  });
});

describe("countV3ResponsesOperation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
  });

  test("returns count and relation in a bare data envelope, with no meta", async () => {
    mockCount.mockResolvedValue({ count: 42, relation: "eq" });

    const body = await (
      await countV3ResponsesOperation({ ...read, searchParams: query(`workspaceId=${WORKSPACE}`) })
    ).json();

    expect(Object.keys(body)).toEqual(["data"]);
    expect(body.data).toEqual({ count: 42, relation: "eq" });
  });

  test("passes the requested precision through", async () => {
    mockCount.mockResolvedValue({ count: 1, relation: "eq" });

    await countV3ResponsesOperation({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&surveyId=${SURVEY.id}&precision=exact`),
    });

    expect(mockCount).toHaveBeenCalledWith(expect.objectContaining({ precision: "exact" }));
  });

  /** ENG-3282: the import estimate counts one survey's responses, so it must not see a restricted one. */
  test("a survey the caller may not read is refused before anything is counted", async () => {
    mockRefuse.mockResolvedValueOnce(new Response(null, { status: 403 }));

    const res = await countV3ResponsesOperation({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&surveyId=${SURVEY.id}`),
    });

    expect(res.status).toBe(403);
    expect(mockRefuse).toHaveBeenCalledWith(
      read.authentication,
      "survey.response_read",
      { type: "survey", id: SURVEY.id },
      read.requestId,
      read.instance
    );
    expect(mockCount).not.toHaveBeenCalled();
  });

  /** The unbounded `count(*)` never reaches the database: refused at the query boundary. */
  test("an unanchored exact count is refused before the service is called", async () => {
    const res = await countV3ResponsesOperation({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&precision=exact`),
    });

    expect(res.status).toBe(400);
    expect(mockCount).not.toHaveBeenCalled();
  });
});

describe("the reads are observed for ENG-2898", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    observations.length = 0;
    mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE, organizationId: "org_1" });
    mockGetSurveys.mockResolvedValue(new Map([[SURVEY.id, SURVEY]]));
    mockKeysetPage.mockResolvedValue([{ id: ROW.id, createdAt: ROW.createdAt, surveyId: ROW.surveyId }]);
    mockHydrate.mockResolvedValue([ROW]);
    mockCount.mockResolvedValue({ count: 1, relation: "eq" });
    mockGetWorkspaceId.mockResolvedValue(WORKSPACE);
    mockGetScoped.mockResolvedValue(ROW);
  });

  test("a list observes its filter, paging flags, survey spread and serialized items", async () => {
    const res = await listV3Responses({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&surveyId=${SURVEY.id}&includeTotalCount=true`),
    });

    expect(mockStartRead).toHaveBeenCalledWith({
      operation: "list",
      authentication: read.authentication,
      instance: read.instance,
    });
    expect(mockReadDone).toHaveBeenCalledTimes(1);
    expect(mockReadDone).toHaveBeenCalledWith(res);
    expect(observations[0]).toMatchObject({
      filter: { workspaceId: WORKSPACE, surveyId: SURVEY.id },
      cursorUsed: false,
      includeTotalCount: true,
      pageSurveyCount: 1,
    });
    expect((observations[0].items as { unresolved: unknown[] }[]).map((item) => item.unresolved)).toEqual([
      [],
    ]);
  });

  /**
   * The names are caller-controlled, so the line carries only key-shaped ones, capped, plus the
   * total — and never a value. `filter[tags]` is the evidence ENG-2897 needs; the rest is noise.
   */
  test("a rejected query logs key-shaped parameter names only, capped, with the total", async () => {
    const unsafe = encodeURIComponent("email=someone@example.com; drop");
    const flood = Array.from({ length: 12 }, (_, i) => `filter[x${i}]=1`).join("&");
    const res = await listV3Responses({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&filter[tags][in]=tag_secret&${unsafe}=1&${flood}`),
    });

    expect(res.status).toBe(400);
    expect(mockLogInfo).toHaveBeenCalledTimes(1);
    const [payload] = mockLogInfo.mock.calls[0] as [{ rejectedParamCount: number; rejectedParams: string[] }];
    expect(payload.rejectedParamCount).toBe(14);
    expect(payload.rejectedParams).toHaveLength(10);
    expect(payload.rejectedParams[0]).toBe("filter[tags][in]");
    expect(JSON.stringify(payload)).not.toContain("tag_secret");
    expect(JSON.stringify(payload)).not.toContain("someone@example.com");
  });

  test("a rejected list query is still handed to the timer, with nothing observed", async () => {
    const res = await listV3Responses({ ...read, searchParams: query(`workspaceId=${WORKSPACE}&limit=x`) });

    expect(res.status).toBe(400);
    expect(mockReadDone).toHaveBeenCalledWith(res);
    expect(observations[0]).toEqual({ operation: "list" });
  });

  test("a count observes its filter and precision", async () => {
    const res = await countV3ResponsesOperation({
      ...read,
      searchParams: query(`workspaceId=${WORKSPACE}&surveyId=${SURVEY.id}&precision=exact`),
    });

    expect(res.status).toBe(200);
    expect(mockReadDone).toHaveBeenCalledWith(res);
    expect(observations[0]).toEqual({
      operation: "count",
      filter: expect.objectContaining({ surveyId: SURVEY.id }),
      precision: "exact",
    });
  });

  test("a get observes the one resource it served, and a 403 exit still reaches the timer", async () => {
    const ok = await getV3Response({ ...read, responseId: ROW.id });
    expect(ok.status).toBe(200);
    expect(mockReadDone).toHaveBeenCalledWith(ok);
    expect(observations[0]).toMatchObject({
      operation: "get",
      items: [expect.objectContaining({ id: ROW.id })],
    });

    mockGetWorkspaceId.mockResolvedValue(null);
    const denied = await getV3Response({ ...read, responseId: ROW.id });
    expect(denied.status).toBe(403);
    expect(mockReadDone).toHaveBeenLastCalledWith(denied);
  });
});

/**
 * The MCP write tools hand the model's arguments to these without a route wrapper in front, so the
 * schema's strictness is the whole of the guard against a field the contract does not define. The
 * shapes are generated, and the generator strips unknown keys unless told otherwise — this proves the
 * raw-input path still refuses one, before anything is read or written.
 */
describe("raw-input writes refuse a field the contract does not define", () => {
  const SURVEY_ID = "clsv000000000000000000001";

  test.each([
    [
      "create",
      () =>
        createV3ResponseFromRawInput({
          ...params,
          body: { surveyId: SURVEY_ID, finished: true, data: {}, createdAt: "2020-01-01" },
        }),
    ],
    [
      "patch",
      () => updateV3ResponseFromRawInput({ ...params, body: { finished: true, createdAt: "2020-01-01" } }),
    ],
  ])("%s answers 400 unsupported_field and touches nothing", async (_operation, call) => {
    const response = await call();

    expect(response.status).toBe(400);
    const problem = (await response.json()) as { invalid_params: { name: string; code?: string }[] };
    expect(problem.invalid_params).toContainEqual(
      expect.objectContaining({ name: "createdAt", code: "unsupported_field" })
    );
    expect(mockRequireAccess).not.toHaveBeenCalled();
    expect(mockGetWorkspaceId).not.toHaveBeenCalled();
    expect(getSurveyForV3Write).not.toHaveBeenCalled();
  });
});
