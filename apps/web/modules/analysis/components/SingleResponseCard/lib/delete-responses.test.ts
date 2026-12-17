import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse as json, requestJsonBody } from "@/modules/api/lib/hook-test-utils";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { deleteResponses } from "./delete-responses";

const WORKSPACE_ID = "clwork1111111111111111111";
const BATCH_DELETE = `/api/v3/responses/batch-delete?workspaceId=${WORKSPACE_ID}`;

const ids = (count: number) => Array.from({ length: count }, (_, index) => `resp${index}`);

const calls = () => vi.mocked(global.fetch).mock.calls;

/** Answers each batch-delete with its own size deleted, unless `answer` says otherwise for that call. */
const answerBatches = (answer: (ids: string[], call: number) => Response | undefined = () => undefined) => {
  let call = 0;
  vi.mocked(global.fetch).mockImplementation((_url, init) =>
    Promise.try(() => {
      const { ids: sent } = requestJsonBody(init) as { ids: string[] };
      call += 1;
      return answer(sent, call) ?? json({ data: { deleted: sent.length } });
    })
  );
};

describe("deleteResponses", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("deletes 100 responses in one batch-delete request", async () => {
    answerBatches();

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(100),
      decrementQuotas: false,
    });

    expect(calls()).toHaveLength(1);
    expect(calls()[0][0]).toBe(BATCH_DELETE);
    expect(calls()[0][1]?.method).toBe("POST");
    expect(result).toEqual({ deleted: ids(100), isShort: false });
  });

  test("splits 101 responses into a batch of 100 and a batch of 1", async () => {
    answerBatches();

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(101),
      decrementQuotas: false,
    });

    expect(calls().map(([, init]) => (requestJsonBody(init) as { ids: string[] }).ids.length)).toEqual([
      100, 1,
    ]);
    expect(result.deleted).toEqual(ids(101));
    expect(result.error).toBeUndefined();
  });

  test("stops at a failed batch: earlier batches count as deleted, the failed and later ones stay", async () => {
    const refusal = { status: 429, detail: "Too many requests" };
    answerBatches((_sent, call) => (call === 2 ? json(refusal, 429) : undefined));

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(250),
      decrementQuotas: false,
    });

    expect(calls()).toHaveLength(2);
    expect(result.deleted).toEqual(ids(100));
    expect(result.error).toBeInstanceOf(V3ApiError);
    expect((result.error as V3ApiError).detail).toBe(refusal.detail);
    expect(result.isShort).toBe(false);
  });

  test("a 403 from batch-delete (a readWrite member, no workspace manage) falls back to the internal delete", async () => {
    const refusal = { status: 403, detail: "You are not allowed to perform this action" };
    vi.mocked(global.fetch).mockImplementation((url, init) =>
      Promise.try(() => {
        if ((url as string).startsWith("/api/v3/responses/batch-delete")) {
          const { ids: sent } = requestJsonBody(init) as { ids: string[] };
          return sent[0] === "resp0" ? json({ data: { deleted: sent.length } }) : json(refusal, 403);
        }
        return new Response(null, { status: 204 });
      })
    );

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(102),
      decrementQuotas: false,
    });

    const internalDeletes = calls().filter(([url]) => (url as string).startsWith("/api/internal/responses/"));
    expect(internalDeletes.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/internal/responses/resp100", "DELETE"],
      ["/api/internal/responses/resp101", "DELETE"],
    ]);
    expect(result).toEqual({ deleted: ids(102), isShort: false });
  });

  test("a batch whose outcome is unknown (no answer) stops the run and asks for a reload", async () => {
    answerBatches((_sent, call) => {
      if (call === 2) throw new TypeError("Failed to fetch");
      return undefined;
    });

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(250),
      decrementQuotas: false,
    });

    expect(calls()).toHaveLength(2);
    expect(result.deleted).toEqual(ids(100));
    expect(result.error).toBeInstanceOf(V3ApiError);
    expect(result.isShort).toBe(true);
  });

  test("a batch deleting fewer than it was sent leaves that batch's rows unconfirmed and flags it", async () => {
    // The server says how many it deleted, not which: none of that batch's ids can be taken as gone.
    answerBatches((sent, call) => (call === 1 ? json({ data: { deleted: sent.length - 1 } }) : undefined));

    const result = await deleteResponses({
      workspaceId: WORKSPACE_ID,
      ids: ids(150),
      decrementQuotas: false,
    });

    expect(calls()).toHaveLength(2);
    expect(result).toEqual({ deleted: ids(150).slice(100), isShort: true });
  });

  test("with decrementQuotas, keeps the per-response internal delete that gives quota places back", async () => {
    vi.mocked(global.fetch).mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));

    const result = await deleteResponses({ workspaceId: WORKSPACE_ID, ids: ids(3), decrementQuotas: true });

    expect(calls().map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/internal/responses/resp0?decrementQuotas=true", "DELETE"],
      ["/api/internal/responses/resp1?decrementQuotas=true", "DELETE"],
      ["/api/internal/responses/resp2?decrementQuotas=true", "DELETE"],
    ]);
    expect(result).toEqual({ deleted: ids(3), isShort: false });
  });
});
