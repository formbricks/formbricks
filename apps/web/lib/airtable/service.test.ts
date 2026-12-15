import { afterEach, describe, expect, test, vi } from "vitest";
import { hungFetch, shortenFetchDeadlines, stalledBodyFetch } from "@/lib/utils/fetch-deadline-test-utils";

vi.mock("../integration/service", () => ({
  createOrUpdateIntegration: vi.fn(),
  getIntegrationByType: vi.fn(),
}));

const { AIRTABLE_REQUEST_TIMEOUT_MS, getBases, writeData } = await import("./service");

const key = { access_token: "token", expiry_date: "2099-01-01T00:00:00.000Z", refresh_token: "refresh" };
const configData = {
  baseId: "base1",
  tableId: "table1",
  tableName: "Responses",
  createdAt: new Date(),
  elementIds: [],
  elements: [],
  includeVariables: false,
  includeHiddenFields: false,
  includeMetadata: false,
  includeCreatedAt: false,
};

// ENG-3765: the response pipeline writes here, one job at a time; a hung Airtable must not hold it for minutes.
describe("Airtable request deadlines", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("gives up on a response write Airtable never answers", { timeout: 2_000 }, async () => {
    const deadline = shortenFetchDeadlines();
    vi.stubGlobal("fetch", hungFetch());

    await expect(writeData(key, configData as never, ["yes"], ["Question"])).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(deadline).toHaveBeenCalledWith(AIRTABLE_REQUEST_TIMEOUT_MS);
  });

  test("gives up when Airtable sends headers and then stalls the body", { timeout: 2_000 }, async () => {
    shortenFetchDeadlines();
    vi.stubGlobal("fetch", stalledBodyFetch('{"bases":['));

    await expect(getBases("token")).rejects.toMatchObject({ name: "TimeoutError" });
  });

  // ENG-3765: the pipeline's sink metric counts a resolved write as delivered.
  test("fails the write when Airtable rejects the record", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/meta/bases/")
          ? new Response(
              JSON.stringify({
                tables: [{ id: "table1", name: "Responses", fields: [{ id: "f1", name: "Question" }] }],
              })
            )
          : new Response(JSON.stringify({ error: { type: "INVALID_VALUE_FOR_COLUMN" } }), { status: 422 })
      )
    );

    await expect(writeData(key, configData as never, ["yes"], ["Question"])).rejects.toThrow(
      "Airtable rejected the record with status 422"
    );
  });
});
