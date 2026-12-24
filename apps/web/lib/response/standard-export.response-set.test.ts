import {
  createInMemoryResponseCount,
  createInMemoryResponseFindFirst,
  createInMemoryResponseFindMany,
} from "./__mocks__/response-find-many.mock";
import {
  type TFindManyArgs,
  buildSurvey,
  defaultLanguageRow,
  isAheadQuery,
  readCalls,
  stubFindMany,
} from "./__mocks__/standard-export-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getOrganizationIdFromWorkspaceId } from "@/modules/survey/lib/organization";
import { getOrganization } from "../organization/service";
import { getSurvey } from "../survey/service";
import { ExportCancelledError } from "../utils/export-cancelled";
import { openStandardExport } from "./standard-export";

/** The pass over the contact attributes: ids, creation times and attributes, nothing else. */
const isKeyPass = (args: TFindManyArgs) =>
  Object.keys(args.select ?? {})
    .sort()
    .join() === "contactAttributes,createdAt,id";

describe("openStandardExport: one set of responses, and what it refuses", () => {
  /** A response as the database holds it: `defaultLanguageRow`, with its own id and creation time. */
  const row = (id: string, createdAt: string) => ({
    ...defaultLanguageRow,
    id,
    createdAt: new Date(createdAt),
  });
  type Row = ReturnType<typeof row>;

  /** `count` responses dated one second apart from `from` on, newest last. */
  const dated = (prefix: string, count: number, from: string) =>
    Array.from({ length: count }, (_, i) =>
      row(`${prefix}-${String(i).padStart(4, "0")}`, new Date(Date.parse(from) + i * 1000).toISOString())
    );

  /** The database holds `rows`: the count, the newest-response lookup and every read answer from them. */
  const holding = (rows: Row[]) => {
    mockedPrisma(prisma).response.findMany.mockImplementation(createInMemoryResponseFindMany(rows));
    mockedPrisma(prisma).response.findFirst.mockImplementation(createInMemoryResponseFindFirst(rows));
    mockedPrisma(prisma).response.count.mockImplementation(createInMemoryResponseCount(rows));
  };

  /**
   * Opens and reads the whole export over `before`; the moment the count is asked for, the database comes to
   * hold `after`, as when responses are created while an export runs. Returns what each pass read: the
   * count, the pass over the contact attributes, the rows.
   */
  const openAndRead = async ({
    before,
    after = before,
    filterCriteria,
  }: {
    before: Row[];
    after?: Row[];
    filterCriteria?: Parameters<typeof openStandardExport>[0]["filterCriteria"];
  }) => {
    holding(before);
    mockedPrisma(prisma).response.count.mockImplementation(async (args) => {
      holding(after);
      return createInMemoryResponseCount(after)(args);
    });

    const exported = await openStandardExport({ surveyId: "survey-123", filterCriteria });
    const rowIds: string[] = [];
    for await (const batch of exported.rows()) rowIds.push(...batch.map((r) => String(r["Response ID"])));

    const { calls, results } = vi.mocked(prisma.response.findMany).mock;
    const keyPassIds: string[] = [];
    for (const [i, [args]] of calls.entries()) {
      if (!isKeyPass(args as TFindManyArgs)) continue;
      keyPassIds.push(...((await results[i].value) as Row[]).map(({ id }) => id));
    }
    return { counted: exported.responseCount, keyPassIds: keyPassIds.sort(), rowIds: rowIds.sort() };
  };

  /** What `openAndRead` returns when every pass read exactly `ids`: the file, its header row and its count are of one set of responses. */
  const everyPassReading = (ids: string[]) => ({
    counted: ids.length,
    keyPassIds: [...ids].sort(),
    rowIds: [...ids].sort(),
  });

  const abortOnBoundaryRead = (controller: AbortController) => {
    mockedPrisma(prisma).response.findFirst.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ createdAt: new Date("2026-04-01") });
    });
  };

  test("every pass reads the set fixed when the export opened: up to the newest response dated no later than now", async () => {
    const before = [row("old", "2026-05-01T00:00:00.000Z"), row("newest", "2026-06-01T12:00:00.000Z")];
    // A response created after the export opened: dated past the newest one there was.
    const read = await openAndRead({
      before,
      after: [...before, row("created-meanwhile", "2026-06-02T00:00:00.000Z")],
    });

    expect(read).toEqual(everyPassReading(["old", "newest"]));
  });

  test("a response dated in the future is kept by its id: it is in every pass, and nothing created meanwhile is", async () => {
    const before = [
      row("up-to-now", "2026-06-01T00:00:00.000Z"),
      row("dated-ahead", "2100-01-01T00:00:00.000Z"),
    ];
    const after = [
      ...before,
      row("created-meanwhile", "2026-06-02T00:00:00.000Z"),
      row("created-meanwhile-dated-ahead", "2100-02-01T00:00:00.000Z"),
    ];

    expect(await openAndRead({ before, after })).toEqual(everyPassReading(["up-to-now", "dated-ahead"]));
  });

  test("exactly as many dated ahead as are kept are still kept by their ids", async () => {
    const before = [
      row("up-to-now", "2026-06-01T00:00:00.000Z"),
      ...dated("ahead", 1000, "2100-01-01T00:00:00.000Z"),
    ];
    const after = [...before, row("created-meanwhile", "2100-06-01T00:00:00.000Z")];

    const read = await openAndRead({ before, after });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(1);
    expect(read).toEqual(everyPassReading(before.map(({ id }) => id)));
  });

  test("more responses dated ahead than are kept: the bound is the newest of all, as the clock cannot tell them apart", async () => {
    const before = [
      row("up-to-now", "2026-04-01T00:00:00.000Z"),
      ...dated("ahead", 1500, "2100-01-01T00:00:00.000Z"),
    ];
    // Created meanwhile: one dated before the newest response there was (let in, the limit of this fallback)
    // and one dated after it (kept out).
    const after = [
      ...before,
      row("inside-the-bound", "2100-01-01T00:00:00.500Z"),
      row("after-newest", "2100-07-01T00:00:00.000Z"),
    ];

    const read = await openAndRead({ before, after });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(2);
    expect(read.rowIds).toContain("inside-the-bound");
    expect(read.rowIds).not.toContain("after-newest");
    expect(read.keyPassIds).toEqual(read.rowIds);
    expect(read.counted).toBe(read.rowIds.length);
    // The query for what is dated ahead is capped: it never reads more than one past what is kept.
    const { calls, results } = vi.mocked(prisma.response.findMany).mock;
    const aheadAt = calls.findIndex(([args]) => isAheadQuery(args as TFindManyArgs));
    expect((await results[aheadAt].value) as unknown[]).toHaveLength(1001);
  });

  test("more dated ahead than are kept, under a filter: the bound is the newest match of the filter, not of all", async () => {
    const before = [
      row("up-to-now", "2026-04-01T00:00:00.000Z"),
      ...dated("ahead", 1500, "2100-01-01T00:00:00.000Z"),
    ];
    // The filter ends just past the 1,200th response dated ahead (00:20:00); one created meanwhile falls
    // between that one and the end date, so only a bound taken among the filter's matches keeps it out.
    const max = new Date("2100-01-01T00:20:00.700Z");
    const after = [...before, row("created-meanwhile", "2100-01-01T00:20:00.500Z")];

    const read = await openAndRead({ before, after, filterCriteria: { createdAt: { max } } });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(2);
    expect(read.counted).toBe(1202);
    expect(read.rowIds).not.toContain("created-meanwhile");
    expect(read.keyPassIds).toEqual(read.rowIds);
  });

  test("no matching response: nothing is read, whatever arrives next", async () => {
    const read = await openAndRead({
      before: [],
      after: [row("created-meanwhile", "2026-06-02T00:00:00.000Z")],
    });

    expect(read).toEqual(everyPassReading([]));
    // The key pass ran, and found nothing: the empty list above is its answer.
    expect(
      vi.mocked(prisma.response.findMany).mock.calls.some(([args]) => isKeyPass(args as TFindManyArgs))
    ).toBe(true);
  });

  test("a filter's own dates still apply: the bound is the newest match inside them, and the end date does not widen it", async () => {
    const inside = [
      row("inside-old", "2025-12-01T00:00:00.000Z"),
      row("inside-newest", "2025-12-20T00:00:00.000Z"),
    ];
    const outside = [
      row("below-start", "2025-01-01T00:00:00.000Z"),
      row("above-end", "2026-02-01T00:00:00.000Z"),
    ];
    const createdAt = {
      min: new Date("2025-06-01T00:00:00.000Z"),
      max: new Date("2026-01-01T00:00:00.000Z"),
    };

    const read = await openAndRead({
      before: [...inside, ...outside],
      // Created meanwhile, inside the filter's dates but after the newest match there was.
      after: [...inside, ...outside, row("created-meanwhile", "2025-12-25T00:00:00.000Z")],
      filterCriteria: { createdAt },
    });

    expect(read).toEqual(everyPassReading(["inside-old", "inside-newest"]));
  });

  describe("the pass over the contact attributes, past its first batch", () => {
    const keyPassCalls = () =>
      vi.mocked(prisma.response.findMany).mock.calls.filter(([args]) => isKeyPass(args as TFindManyArgs));

    /** One more response than a batch of the pass reads; the oldest, read last, carries the only attribute. */
    const pastOneBatch = () => {
      const rows = dated("response", 5001, "2026-01-01T00:00:00.000Z");
      rows[0] = { ...rows[0], contactAttributes: { plan: "pro" } };
      return rows;
    };

    test("a second batch is read after the first, from where it ended, and its attributes are columns", async () => {
      const findMany = createInMemoryResponseFindMany(pastOneBatch());
      mockedPrisma(prisma).response.findMany.mockImplementation(async (args) => {
        // A pass that does not move on from its first batch would read it for ever: fail it instead.
        if (isKeyPass(args) && keyPassCalls().length > 3) throw new Error("the pass does not advance");
        return findMany(args);
      });

      const exported = await openStandardExport({ surveyId: "survey-123" });

      expect(keyPassCalls()).toHaveLength(2);
      expect(exported.headers).toContain("person.plan");
    });

    test("an abort after the first batch stops the pass before the second is read", async () => {
      const controller = new AbortController();
      holding(pastOneBatch());
      const findMany = createInMemoryResponseFindMany(pastOneBatch());
      mockedPrisma(prisma).response.findMany.mockImplementation(async (args) => {
        const batch = await findMany(args);
        if (isKeyPass(args)) controller.abort();
        return batch;
      });

      await expect(
        openStandardExport({ surveyId: "survey-123", signal: controller.signal })
      ).rejects.toBeInstanceOf(ExportCancelledError);
      expect(keyPassCalls()).toHaveLength(1);
    });
  });

  describe("when the rows differ from the count", () => {
    const readAll = async (exported: Awaited<ReturnType<typeof openStandardExport>>) => {
      for await (const batch of exported.rows()) void batch;
    };

    test("a warning says so, with the counts and no response data", async () => {
      // Two responses are there to be read; the count was taken when three matched.
      vi.mocked(prisma.response.count).mockResolvedValue(3);

      await readAll(await openStandardExport({ surveyId: "survey-123" }));

      expect(vi.mocked(logger.warn)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(logger.warn).mock.calls[0][0]).toEqual({
        component: "export",
        surveyId: "survey-123",
        responseCount: 3,
        written: 2,
      });
    });

    test("no warning when the rows are the ones counted", async () => {
      await readAll(await openStandardExport({ surveyId: "survey-123" }));

      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
    });

    test("no warning when the export is cancelled part of the way", async () => {
      const controller = new AbortController();
      vi.mocked(prisma.response.count).mockResolvedValue(3);
      const exported = await openStandardExport({ surveyId: "survey-123", signal: controller.signal });
      controller.abort();

      await expect(readAll(exported)).rejects.toBeInstanceOf(ExportCancelledError);
      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
    });
  });

  test("more responses than the file can hold is refused on the count, before the attributes are read", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(11);

    await expect(openStandardExport({ surveyId: "survey-123", maxResponses: 10 })).rejects.toMatchObject({
      name: "StandardExportTooLargeError",
      responseCount: 11,
      maxResponses: 10,
    });
    expect(readCalls()).toHaveLength(0);
    // Only the query for the responses dated ahead ran, before the count.
    expect(vi.mocked(prisma.response.findMany)).toHaveBeenCalledTimes(1);
  });

  test("exactly the most the file can hold is not refused", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(10);

    await expect(openStandardExport({ surveyId: "survey-123", maxResponses: 10 })).resolves.toBeDefined();
  });

  test("with the person columns off, a hidden field named person.* still reads the attributes it could be mistaken for", async () => {
    const survey = buildSurvey();
    const hiddenFields = { enabled: true, fieldIds: ["person.plan"] };
    const withHidden = {
      ...survey,
      hiddenFields,
      embeddedFields: embeddedFieldsFromLegacyInput({ ...survey, hiddenFields }),
    } as unknown as TSurvey;
    vi.mocked(getSurvey).mockResolvedValue(withHidden);

    stubFindMany(() =>
      Promise.resolve([
        { ...defaultLanguageRow, contactAttributes: { plan: "pro" }, data: { "person.plan": "gold" } },
      ])
    );

    const exported = await openStandardExport({ surveyId: "survey-123", excludedColumns: ["person"] });

    // The attributes are read, and the hidden field's label is told apart from the column `plan` would be.
    expect(readCalls()).toHaveLength(1);
    expect(exported.headers).toContain("person.plan (person.plan)");
    expect(exported.headers).not.toContain("person.plan");
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) rows.push(...batch);
    expect(rows[0]["person.plan (person.plan)"]).toBe("gold");
  });

  test("an abort while the survey is read stops it before any other query", async () => {
    const controller = new AbortController();
    vi.mocked(getSurvey).mockImplementation(() => {
      controller.abort();
      return Promise.resolve(buildSurvey());
    });

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.findMany)).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
  });

  test("an abort while the boundary queries run, with nothing dated ahead, stops it before the organization is looked up", async () => {
    const controller = new AbortController();
    abortOnBoundaryRead(controller);

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(getOrganizationIdFromWorkspaceId)).not.toHaveBeenCalled();
  });

  test("an abort while the boundary queries run stops it before the fallback bound is read", async () => {
    const controller = new AbortController();
    stubFindMany(
      () => Promise.resolve([defaultLanguageRow]),
      Array.from({ length: 1001 }, (_, i) => ({ id: `ahead-${i}` }))
    );
    abortOnBoundaryRead(controller);

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
  });

  test("an abort while the organization is looked up stops it before the count", async () => {
    const controller = new AbortController();
    vi.mocked(getOrganizationIdFromWorkspaceId).mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve("org-123");
    });

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
    expect(vi.mocked(getOrganization)).not.toHaveBeenCalled();
  });
});
