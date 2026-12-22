import { analysisPlan, mocks, withId } from "./__mocks__/export-response-setup";
import { describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { readZip } from "@/lib/analysis-export/__fixtures__/read-zip";
import { buildSampleExport } from "@/lib/analysis-export/__fixtures__/sample-export";
import { StandardExportTooLargeError } from "@/lib/response/standard-export";
import { ExportCancelledError } from "@/lib/utils/export-cancelled";
import { buildExportResponse, countExportResponses, stopWhenAborted } from "./export-response";

const signal = new AbortController().signal;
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
