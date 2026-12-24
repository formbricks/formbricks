import { afterEach, expect, test, vi } from "vitest";
import { loadBackportTickets } from "./linear-issues.mjs";

afterEach(() => vi.unstubAllGlobals());

// A cursor that never ends must fail the read, not loop until the job times out.
test("loadBackportTickets fails past its page cap instead of paging forever", async () => {
  const page = { data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "next" } } } };
  const fetch = vi.fn(async () => new Response(JSON.stringify(page)));
  vi.stubGlobal("fetch", fetch);

  await expect(loadBackportTickets("key")).rejects.toThrow("more than 20 pages of backport tickets");
  expect(fetch).toHaveBeenCalledTimes(20);
});
