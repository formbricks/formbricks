import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MAX_POPUP_OPENER_PAGES, listPopupOpeners, readPopupStatuses } from "./popup-opener-api";

/** A creative that opens the Pop-up, as `GET /api/v3/creatives?popupId=` lists it. */
const opener = (index: number) => ({
  id: `creative-${index}`,
  name: `Creative ${index}`,
  type: "feedbackButton",
  displayStatus: "paused",
  displayStatusReason: "popupNotActive",
});

/** `GET /api/v3/creatives?popupId=` as the API pages it: `limit` a page, a cursor while more follow. */
const serveOpeners = (total: number, { endless = false } = {}) => {
  const openers = Array.from({ length: total }, (_, index) => opener(index));
  const fetchMock = vi.fn(async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    const start = Number(params.get("cursor") ?? 0);
    const limit = Number(params.get("limit"));
    const end = start + limit;
    const nextCursor = endless || end < total ? String(end) : null;
    return Response.json({ data: openers.slice(start, end), meta: { limit, nextCursor } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listPopupOpeners", () => {
  test("reads every page, so a takedown names all 251", async () => {
    const fetchMock = serveOpeners(251);

    const openers = await listPopupOpeners({ workspaceId: "ws", popupId: "pp" });

    expect(openers).toHaveLength(251);
    expect(openers[250]).toEqual({
      id: "creative-250",
      name: "Creative 250",
      type: "feedbackButton",
      state: { status: "paused", reason: "popupNotActive" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("fails, rather than return some of them, for a Pop-up opened by more than its ceiling", async () => {
    const fetchMock = serveOpeners(1, { endless: true });

    await expect(listPopupOpeners({ workspaceId: "ws", popupId: "pp" })).rejects.toThrow(
      "Pop-up pp is opened by more than"
    );
    expect(fetchMock).toHaveBeenCalledTimes(MAX_POPUP_OPENER_PAGES);
  });
});

describe("readPopupStatuses", () => {
  test("reads each Pop-up's status now, over the one the editor knew", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/stored")
        ? Response.json({ data: { id: "stored", displayStatus: "active" } })
        : Response.json({ data: { id: "picked", displayStatus: "paused" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    const known = new Map([
      ["stored", "paused" as const],
      ["picked", "active" as const],
    ]);

    const statuses = await readPopupStatuses(new QueryClient(), ["stored", "picked", "stored"], known);

    expect(statuses).toEqual(
      new Map([
        ["stored", "active"],
        ["picked", "paused"],
      ])
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("keeps the known status of a Pop-up whose read fails, and leaves out one it never knew", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { title: "Not Found", status: 404, code: "not_found", detail: "Gone" },
          { status: 404, headers: { "Content-Type": "application/problem+json" } }
        )
      )
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const statuses = await readPopupStatuses(client, ["stored", "unknown"], new Map([["stored", "paused"]]));

    expect(statuses).toEqual(new Map([["stored", "paused"]]));
  });
});
