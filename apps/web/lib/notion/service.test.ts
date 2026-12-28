import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TIntegrationNotionConfig } from "@formbricks/types/integration/notion";
import { hungFetch, shortenFetchDeadlines, stalledBodyFetch } from "@/lib/utils/fetch-deadline-test-utils";
import { NotionApiError } from "./errors";

const mocks = vi.hoisted(() => ({ getIntegrationByType: vi.fn() }));

vi.mock("../integration/service", () => ({ getIntegrationByType: mocks.getIntegrationByType }));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "test-key" }));
vi.mock("@/lib/crypto", () => ({ symmetricDecrypt: vi.fn(() => "notion-token") }));

const { getNotionDatabases, NOTION_REQUEST_TIMEOUT_MS, writeData } = await import("./service");

const notionConfig = {
  key: { access_token: "encrypted", bot_id: "bot1" },
  data: [],
} as unknown as TIntegrationNotionConfig;

describe("Notion requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getIntegrationByType.mockResolvedValue({
      id: "integration1",
      type: "notion",
      config: notionConfig,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("lists the databases Notion returns, under the deadline", async () => {
    const notion = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [{ id: "db1" }] })));
    vi.stubGlobal("fetch", notion);

    await expect(getNotionDatabases("ws1")).resolves.toEqual([{ id: "db1" }]);
    expect(notion).toHaveBeenCalledWith(
      "https://api.notion.com/v1/search",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  describe("when Notion never answers", () => {
    beforeEach(() => {
      shortenFetchDeadlines();
      vi.stubGlobal("fetch", hungFetch());
    });

    test.each([
      ["the database search", () => getNotionDatabases("ws1")],
      ["a page write", () => writeData("db1", { Name: { title: [] } }, notionConfig)],
    ])("%s rejects with a timeout NotionApiError", { timeout: 2_000 }, async (_label, call) => {
      const error = await call().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(NotionApiError);
      expect(error).toMatchObject({ code: "timeout" });
      expect(AbortSignal.timeout).toHaveBeenCalledWith(NOTION_REQUEST_TIMEOUT_MS);
    });
  });

  test(
    "the database search rejects with a timeout NotionApiError when Notion's body stalls",
    { timeout: 2_000 },
    async () => {
      shortenFetchDeadlines();
      vi.stubGlobal("fetch", stalledBodyFetch('{"results":['));

      await expect(getNotionDatabases("ws1")).rejects.toMatchObject({
        name: "NotionApiError",
        code: "timeout",
      });
    }
  );

  test("passes a failure that isn't a timeout through unchanged", async () => {
    const failure = new TypeError("fetch failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));

    await expect(getNotionDatabases("ws1")).rejects.toBe(failure);
  });

  // ENG-3765: the pipeline's sink metric counts a resolved write as delivered.
  test("fails the write when Notion rejects the page", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 400 })));

    await expect(writeData("db1", {}, notionConfig)).rejects.toThrow(
      "Notion rejected the page with status 400"
    );
  });
});
