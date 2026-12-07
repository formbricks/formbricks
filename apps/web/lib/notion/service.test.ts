import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NotionApiError } from "./errors";

const mocks = vi.hoisted(() => ({ getIntegrationByType: vi.fn() }));

vi.mock("../integration/service", () => ({ getIntegrationByType: mocks.getIntegrationByType }));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "test-key" }));
vi.mock("@/lib/crypto", () => ({ symmetricDecrypt: vi.fn(() => "notion-token") }));

const { getNotionDatabases, NOTION_REQUEST_TIMEOUT_MS, writeData } = await import("./service");

const notionConfig = { key: { access_token: "encrypted", bot_id: "bot1" }, data: [] };

/** A Notion that never answers: the request settles only when its signal aborts it. */
const hungFetch = () =>
  vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })
  );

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
      const realTimeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation(() => realTimeout(20));
      vi.stubGlobal("fetch", hungFetch());
    });

    test.each([
      ["the database search", () => getNotionDatabases("ws1")],
      ["a page write", () => writeData("db1", { Name: { title: [] } }, notionConfig as never)],
    ])("%s rejects with a timeout NotionApiError", { timeout: 2_000 }, async (_label, call) => {
      const error = await call().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(NotionApiError);
      expect(error).toMatchObject({ code: "timeout" });
      expect(AbortSignal.timeout).toHaveBeenCalledWith(NOTION_REQUEST_TIMEOUT_MS);
    });
  });

  test("passes a failure that isn't a timeout through unchanged", async () => {
    const failure = new TypeError("fetch failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));

    await expect(getNotionDatabases("ws1")).rejects.toBe(failure);
  });
});
