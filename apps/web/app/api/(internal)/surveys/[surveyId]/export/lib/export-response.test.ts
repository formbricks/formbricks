import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { readZip } from "@/lib/analysis-export/__fixtures__/read-zip";
import { buildSampleExport, sampleSurvey } from "@/lib/analysis-export/__fixtures__/sample-export";
import { StandardExportTooLargeError } from "@/lib/response/standard-export";
import { ExportCancelledError } from "@/lib/utils/export-cancelled";
import { buildExportResponse, countExportResponses, stopWhenAborted } from "./export-response";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  attributeKeys: vi.fn(),
  openStandardExport: vi.fn(),
  openAnalysisExport: vi.fn(),
  cap: { value: undefined as number | undefined },
}));

vi.mock("./export-limits", () => ({
  get EXCEL_EXPORT_MAX_CELLS() {
    return mocks.cap.value;
  },
}));

vi.mock("@formbricks/database", () => ({
  prisma: { response: { count: mocks.count }, contactAttributeKey: { findMany: mocks.attributeKeys } },
}));
vi.mock("@/lib/response/standard-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/response/standard-export")>()),
  openStandardExport: mocks.openStandardExport,
}));
vi.mock("@/lib/response/where-clause", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/response/where-clause")>()),
  buildWhereClause: () => ({ finished: true }),
}));
vi.mock("@/lib/analysis-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analysis-export")>()),
  openAnalysisExport: mocks.openAnalysisExport,
}));

const signal = new AbortController().signal;
const withId = { ...sampleSurvey, id: "survey1" };
const survey = { ...withId, name: "My Survey" } as never;
const baseArgs = { survey, isQuotasAllowed: false, timeZone: "UTC", signal };

/** What `openStandardExport` hands over: a header row, a count, and the rows in the batches given. */
const standardExport = (
  rows: Record<string, string | number>[][] = [[{ "No.": 1, "Response ID": "r1" }]],
  headers = ["No.", "Response ID"]
) => ({
  headers,
  responseCount: rows.flat().length,
  rows: async function* () {
    for (const batch of rows) yield Promise.resolve(batch);
  },
});

const analysisPlan = (display: "codes" | "both", output: "csv" | "xlsx") =>
  ({
    kind: "analysis",
    format: output === "xlsx" ? "xlsx" : "csv",
    display,
    output,
    include: { datamap: false, unmappedValues: false, spssSyntax: false },
  }) as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.attributeKeys.mockResolvedValue([]);
  mocks.cap.value = undefined;
});

describe("countExportResponses", () => {
  test("the Standard export counts every matching response and leaves none out", async () => {
    mocks.count.mockResolvedValue(9);
    const counts = await countExportResponses({
      survey: withId as never,
      plan: { kind: "standard", format: "csv" },
    });
    expect(counts).toMatchObject({ included: 9, lowQualityLeftOut: 0, total: 9, excel: null });
    expect(mocks.count).toHaveBeenCalledWith({ where: { surveyId: withId.id, finished: true } });
    expect(mocks.count).toHaveBeenCalledWith({ where: { surveyId: withId.id } });
  });

  test("the Standard export lists its columns for the picker, one entry per question", async () => {
    mocks.count.mockResolvedValue(1);
    const { columnGroups } = await countExportResponses({
      survey: withId as never,
      plan: { kind: "standard", format: "csv" },
    });
    expect(columnGroups.slice(0, 3)).toEqual([
      { id: "no", label: "no." },
      { id: "responseId", label: "responseId" },
      { id: "timestamp", label: "timestamp" },
    ]);
    expect(columnGroups.some((group) => group.id.startsWith("q:"))).toBe(true);
  });

  test("an Analysis export lists its own columns", async () => {
    mocks.count.mockResolvedValue(1);
    const { columnGroups } = await countExportResponses({
      survey: withId as never,
      plan: analysisPlan("codes", "csv"),
    });
    expect(columnGroups[0]).toEqual({ id: "r:response_id", label: "responseId" });
  });

  test("the contact attributes of the workspace are columns of the list", async () => {
    mocks.count.mockResolvedValue(1);
    mocks.attributeKeys.mockResolvedValue([{ key: "plan" }, { key: "firstName" }]);
    const { columnGroups } = await countExportResponses({
      survey: { ...withId, workspaceId: "ws1" } as never,
      plan: analysisPlan("codes", "csv"),
    });
    expect(columnGroups.filter((group) => group.label.startsWith("person."))).toEqual([
      { id: "e:person_plan", label: "person.plan" },
      { id: "e:person_first_name", label: "person.firstName" },
    ]);
    expect(mocks.attributeKeys).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { directory: { workspaces: { some: { id: "ws1" } } }, attributes: { some: {} } },
      })
    );
  });

  test("an Analysis export counts without Low quality and reports how many it leaves out", async () => {
    mocks.count.mockImplementation(({ where }: { where: { AND?: [unknown, { outcome: unknown }] } }) => {
      if (!where.AND) return Promise.resolve(20);
      return Promise.resolve(where.AND[1].outcome === null ? 8 : 3);
    });
    const plan = {
      kind: "analysis",
      format: "csv",
      display: "codes",
      output: "csv",
      include: { datamap: false, unmappedValues: false, spssSyntax: false },
    } as const;
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      included: 8,
      lowQualityLeftOut: 3,
      total: 20,
    });
  });

  test("includeLowQuality counts them in and leaves none out; the Low quality in scope is counted either way", async () => {
    mocks.count.mockImplementation(({ where }: { where: unknown }) => {
      const text = JSON.stringify(where);
      if (text.includes('"outcome":"lowQuality"')) return Promise.resolve(3);
      return Promise.resolve(text.includes('"outcome":null') ? 8 : 11);
    });
    const plan = analysisPlan("codes", "csv");
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      included: 8,
      lowQualityLeftOut: 3,
      lowQualityInScope: 3,
    });
    expect(
      await countExportResponses({ survey: withId as never, plan, includeLowQuality: true })
    ).toMatchObject({ included: 11, lowQualityLeftOut: 0, lowQualityInScope: 3 });
  });

  test("the Standard export can leave Low quality out too, and says how many", async () => {
    mocks.count.mockImplementation(({ where }: { where: unknown }) =>
      Promise.resolve(JSON.stringify(where).includes('"outcome":"lowQuality"') ? 2 : 10)
    );
    const plan = { kind: "standard", format: "csv" } as const;
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      lowQualityLeftOut: 0,
      lowQualityInScope: 2,
    });
    expect(
      await countExportResponses({ survey: withId as never, plan, includeLowQuality: false })
    ).toMatchObject({ lowQualityLeftOut: 2, lowQualityInScope: 2 });
  });

  test("a filter that selects Low quality leaves nothing out", async () => {
    mocks.count.mockResolvedValue(4);
    const plan = {
      kind: "analysis",
      format: "csv",
      display: "codes",
      output: "csv",
      include: { datamap: false, unmappedValues: false, spssSyntax: false },
    } as const;
    expect(
      await countExportResponses({ survey: withId as never, plan, filter: { outcome: "lowQuality" } })
    ).toMatchObject({
      included: 4,
      lowQualityLeftOut: 0,
      lowQualityInScope: 0,
    });
  });

  test("a filter that selects Low quality wins over the Standard export's unticked box", async () => {
    mocks.count.mockResolvedValue(4);
    expect(
      await countExportResponses({
        survey: withId as never,
        plan: { kind: "standard", format: "csv" },
        filter: { outcome: "lowQuality" },
        includeLowQuality: false,
      })
    ).toMatchObject({ included: 4, lowQualityLeftOut: 0, lowQualityInScope: 0 });
  });

  describe("the Excel size an Analysis export would have", () => {
    const sampleCount = (display: "codes" | "both", cap: number | undefined) => {
      mocks.cap.value = cap;
      mocks.count.mockResolvedValue(8);
      return countExportResponses({
        survey: withId as never,
        plan: analysisPlan(display, "csv"),
      });
    };

    test("is the data sheets' cells, whichever format is chosen, against the cap", async () => {
      // one data sheet: columns x (8 responses + header), so the cells are a multiple of 9
      const cells = (await sampleCount("codes", undefined)).excel?.cells ?? 0;
      expect(cells).toBeGreaterThan(0);
      expect(cells % 9).toBe(0);
      expect((await sampleCount("codes", cells)).excel).toEqual({ cells, maxCells: cells, tooLarge: false });
      expect((await sampleCount("codes", cells - 1)).excel?.tooLarge).toBe(true);
    });

    test("Text and code is two sheets", async () => {
      const one = (await sampleCount("codes", undefined)).excel?.cells ?? 0;
      expect((await sampleCount("both", undefined)).excel?.cells).toBe(2 * one);
    });

    test("with no cap nothing is too large and the cap reads null", async () => {
      expect((await sampleCount("codes", undefined)).excel).toMatchObject({
        maxCells: null,
        tooLarge: false,
      });
    });
  });
});

describe("buildExportResponse", () => {
  test("the Standard CSV streams the rows the export hands over, with the existing path's bytes", async () => {
    mocks.openStandardExport.mockResolvedValue(
      standardExport([[{ "No.": 1, "Response ID": "r1" }], [{ "No.": 2, "Response ID": 'say "hi"' }]])
    );
    const result = await buildExportResponse({
      ...baseArgs,
      plan: { kind: "standard", format: "csv" },
      filter: { responseIds: ["a"] },
    });
    if (!result.ok) throw new Error("expected a file");
    expect(mocks.openStandardExport).toHaveBeenCalledWith({
      surveyId: withId.id,
      filterCriteria: { responseIds: ["a"] },
      excludedColumns: [],
      signal,
    });
    expect(await result.response.text()).toBe('"No.","Response ID"\n1,"r1"\n2,"say ""hi"""');
    expect(mocks.openAnalysisExport).not.toHaveBeenCalled();
    expect(result.response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="export-my_survey-.*\.csv"$/
    );
  });

  test("the Standard export leaves Low quality out only when asked, and the Analysis export includes it only when asked", async () => {
    mocks.openStandardExport.mockImplementation(() => Promise.resolve(standardExport()));
    const standard = { kind: "standard", format: "csv" } as const;
    await buildExportResponse({ ...baseArgs, plan: standard });
    expect(mocks.openStandardExport).toHaveBeenLastCalledWith(
      expect.objectContaining({ filterCriteria: undefined })
    );
    await buildExportResponse({ ...baseArgs, plan: standard, includeLowQuality: false });
    expect(mocks.openStandardExport).toHaveBeenLastCalledWith(
      expect.objectContaining({ filterCriteria: { excludeLowQuality: true } })
    );

    mocks.openAnalysisExport.mockResolvedValue(buildSampleExport("codes"));
    await buildExportResponse({ ...baseArgs, plan: analysisPlan("codes", "csv"), includeLowQuality: true });
    expect(mocks.openAnalysisExport).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeLowQuality: true })
    );
  });

  test("Compress into .zip wraps the streamed Standard CSV, bytes unchanged, in a zip of one file", async () => {
    mocks.openStandardExport.mockResolvedValue(standardExport());
    const result = await buildExportResponse({
      ...baseArgs,
      plan: { kind: "standard", format: "csv", zip: true },
    });
    if (!result.ok) throw new Error("expected a file");
    expect(result.response.headers.get("Content-Type")).toBe("application/zip");
    const disposition = result.response.headers.get("Content-Disposition") ?? "";
    expect(disposition).toMatch(/^attachment; filename="export-my_survey-.*\.zip"$/);
    const entries = readZip(Buffer.from(await result.response.arrayBuffer()));
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toMatch(/^export-my_survey-.*\.csv$/);
    expect(entries[0].data.toString()).toBe('"No.","Response ID"\n1,"r1"');
  });

  test("columns switched off in the modal reach the Standard export as group ids", async () => {
    mocks.openStandardExport.mockResolvedValue(standardExport());
    await buildExportResponse({
      ...baseArgs,
      plan: { kind: "standard", format: "csv" },
      excludedColumns: ["no", "tags"],
    });
    expect(mocks.openStandardExport).toHaveBeenCalledWith(
      expect.objectContaining({ excludedColumns: ["no", "tags"] })
    );
  });

  test("with every column switched off there is nothing to export", async () => {
    const every = (
      await countExportResponses({ survey: withId as never, plan: { kind: "standard", format: "csv" } })
    ).columnGroups.map((group) => group.id);
    const result = await buildExportResponse({
      ...baseArgs,
      plan: { kind: "standard", format: "csv" },
      excludedColumns: every,
    });
    expect(result).toMatchObject({ ok: false, reason: "no_columns" });
    expect(mocks.openStandardExport).not.toHaveBeenCalled();
  });

  test("an Analysis export drops the columns of a switched-off group", async () => {
    mocks.openAnalysisExport.mockResolvedValue(buildSampleExport("codes"));
    const result = await buildExportResponse({
      ...baseArgs,
      plan: analysisPlan("codes", "csv"),
      excludedColumns: ["r:language", "r:outcome"],
    });
    if (!result.ok) throw new Error("expected a file");
    const header = (await result.response.text()).split("\n")[0];
    expect(header).toContain("response_id");
    expect(header).not.toContain("language");
    expect(header).not.toContain("outcome");
  });

  test("the Standard Excel file streams as a workbook with one text-typed sheet", async () => {
    mocks.openStandardExport.mockResolvedValue(standardExport([[{ "No.": 1, "Response ID": "=1+1" }]]));
    const result = await buildExportResponse({
      ...baseArgs,
      plan: { kind: "standard", format: "xlsx" },
    });
    if (!result.ok) throw new Error("expected a file");
    const entries = readZip(Buffer.from(await result.response.arrayBuffer()));
    const sheet = entries.find((entry) => entry.name === "xl/worksheets/sheet1.xml")?.data.toString() ?? "";
    expect(sheet).toContain("=1+1");
    expect(sheet).not.toContain("<f>");
    expect(result.response.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  });

  test("a Standard Excel file Excel could not hold is refused before the response starts, pointing to CSV", async () => {
    mocks.openStandardExport.mockRejectedValue(new StandardExportTooLargeError(1_048_576, 1_048_575));
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "xlsx" } });
    expect(result).toMatchObject({ ok: false, reason: "excel_too_large" });
    if (result.ok) return;
    expect(result.message).toMatch(/CSV/);
    expect(mocks.openStandardExport).toHaveBeenCalledWith(
      expect.objectContaining({ maxResponses: 1_048_575 })
    );
  });

  test("only an Excel file has a row limit: a CSV asks for none", async () => {
    mocks.openStandardExport.mockResolvedValue(standardExport());
    await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } });
    expect(mocks.openStandardExport).toHaveBeenCalledWith(
      expect.objectContaining({ maxResponses: undefined })
    );
  });

  test("a database error reading the first batch is an error, not a download that breaks half way", async () => {
    mocks.openStandardExport.mockResolvedValue({
      headers: ["No."],
      responseCount: 1,
      rows: async function* () {
        yield Promise.reject(new Error("database went away"));
      },
    });
    await expect(
      buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } })
    ).rejects.toThrow("database went away");
  });

  test("a failure after the response started is logged and cuts the download short", async () => {
    mocks.openStandardExport.mockResolvedValue({
      headers: ["No."],
      responseCount: 2,
      rows: async function* () {
        yield Promise.resolve([{ "No.": 1 }]);
        throw new Error("database went away");
      },
    });
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } });
    if (!result.ok) throw new Error("expected a response");

    await expect(result.response.text()).rejects.toThrow(/database went away|failed|aborted|terminated/i);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: withId.id }),
      "The Standard export failed after it started"
    );
  });

  test("a body cancelled while it is being read closes the source", async () => {
    let closed = false;
    mocks.openStandardExport.mockResolvedValue({
      headers: ["No."],
      responseCount: 2,
      rows: async function* () {
        try {
          yield Promise.resolve([{ "No.": 1 }]);
          yield Promise.resolve([{ "No.": 2 }]);
        } finally {
          closed = true;
        }
      },
    });
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } });
    if (!result.ok) throw new Error("expected a response");

    const reader = result.response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  test("a Standard Excel file with more columns than a sheet holds is refused", async () => {
    const headers = Array.from({ length: 16_385 }, (_, i) => `c${i}`);
    mocks.openStandardExport.mockResolvedValue(standardExport([], headers));
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "xlsx" } });
    expect(result).toMatchObject({ ok: false, reason: "excel_too_large" });
  });

  test("the same count is no limit to a Standard CSV", async () => {
    mocks.openStandardExport.mockResolvedValue({ ...standardExport(), responseCount: 5_000_000 });
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } });
    expect(result.ok).toBe(true);
  });

  test("a Standard export stops reading once the client is gone", async () => {
    const controller = new AbortController();
    const rows = vi.fn(async function* () {
      yield Promise.resolve([{ "No.": 1, "Response ID": "r1" }]);
      yield Promise.resolve([{ "No.": 2, "Response ID": "r2" }]);
    });
    mocks.openStandardExport.mockResolvedValue({ headers: ["No.", "Response ID"], responseCount: 2, rows });
    const result = await buildExportResponse({
      ...baseArgs,
      signal: controller.signal,
      plan: { kind: "standard", format: "csv" },
    });
    if (!result.ok) throw new Error("expected a file");
    const reader = (result.response.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    controller.abort();
    await expect(
      (async () => {
        for (;;) if ((await reader.read()).done) return;
      })()
    ).rejects.toBeInstanceOf(ExportCancelledError);
    // The client leaving is not a failure of the export.
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("a Standard export with no responses is the header row alone", async () => {
    mocks.openStandardExport.mockResolvedValue({
      headers: ["No.", "Response ID"],
      responseCount: 0,
      rows: async function* () {
        // no batches
      },
    });
    const result = await buildExportResponse({ ...baseArgs, plan: { kind: "standard", format: "csv" } });
    if (!result.ok) throw new Error("expected a file");

    expect((await result.response.text()).trim()).toBe('"No.","Response ID"');
  });

  test("a Code only CSV streams: BOM, header, then one row per response", async () => {
    mocks.openAnalysisExport.mockResolvedValue(buildSampleExport("codes"));
    const result = await buildExportResponse({
      ...baseArgs,
      plan: {
        kind: "analysis",
        format: "csv",
        display: "codes",
        output: "csv",
        include: { datamap: false, unmappedValues: false, spssSyntax: false },
      },
    });
    if (!result.ok) throw new Error("expected a file");
    const bytes = new Uint8Array(await result.response.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text.split("\r\n").filter(Boolean)).toHaveLength(4);
    expect(mocks.openAnalysisExport).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: withId.id, answers: "codes" })
    );
    expect(result.response.headers.get("Content-Disposition")).toMatch(/\.csv"$/);
  });
});

describe("buildExportResponse Excel cap", () => {
  const run = (cap: number | undefined) => {
    mocks.cap.value = cap;
    mocks.openAnalysisExport.mockResolvedValue(buildSampleExport("both"));
    return buildExportResponse({ ...baseArgs, plan: analysisPlan("both", "xlsx") });
  };

  test("a workbook over the cap is refused before any row is read, and the message points to CSV", async () => {
    const result = await run(10);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("excel_too_large");
    expect(result.message).toMatch(/CSV/);
    expect(result.message).toContain("10");
  });

  test("a workbook within the cap is built", async () => {
    const result = await run(10_000);
    expect(result.ok).toBe(true);
  });
});

describe("stopWhenAborted", () => {
  test("stops reading once the client is gone", async () => {
    const controller = new AbortController();
    const exported = stopWhenAborted(buildSampleExport("codes"), controller.signal);
    const batches = exported.rows();
    await batches.next();
    controller.abort();
    await expect(batches.next()).rejects.toBeInstanceOf(ExportCancelledError);
  });
});
