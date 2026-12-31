import { afterEach, describe, expect, test, vi } from "vitest";
import { deleteFeedbackRecords } from "./api-client";

afterEach(() => {
  vi.unstubAllGlobals();
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("deleteFeedbackRecords", () => {
  test("POSTs the ids to the workspace's batch-delete route and unwraps the result", async () => {
    const result = {
      deletedCount: 1,
      deletedIds: ["rec-1"],
      notDeletedIds: ["rec-2"],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: result }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteFeedbackRecords("ws-1", ["rec-1", "rec-2"])).resolves.toEqual(result);

    const url = new URL(fetchMock.mock.calls[0][0] as string, "http://localhost");
    expect(url.pathname).toBe("/api/internal/feedback-records/batch-delete");
    expect(url.searchParams.get("workspaceId")).toBe("ws-1");
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ids: ["rec-1", "rec-2"] }),
        headers: { "Content-Type": "application/json" },
      })
    );
  });

  test("sends the datasets the ids live in when given", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ data: { deletedCount: 0, deletedIds: [], notDeletedIds: [] } }));
    vi.stubGlobal("fetch", fetchMock);

    await deleteFeedbackRecords("ws-1", ["rec-1"], ["ds-1"]);

    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({ body: JSON.stringify({ ids: ["rec-1"], datasetIds: ["ds-1"] }) })
    );
  });

  test("throws the API's problem when the delete is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 403, detail: "Not authorized" }), {
          status: 403,
          headers: { "Content-Type": "application/problem+json" },
        })
      )
    );

    await expect(deleteFeedbackRecords("ws-1", ["rec-1"])).rejects.toMatchObject({
      name: "V3ApiError",
      status: 403,
      message: "Not authorized",
    });
  });
});
