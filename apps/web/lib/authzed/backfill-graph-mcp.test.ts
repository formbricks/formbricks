import { expect, test, vi } from "vitest";
import { visitKnowledgeGraphMcpGrantPages } from "./backfill-graph-mcp";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";

for (const bad of [
  { ids: ["b"], throughId: "z" },
  { ids: ["c", "c"], throughId: "z" },
  { ids: ["c"], throughId: "zz" },
  { ids: ["zz"], throughId: "z" },
  { ids: ["c"], throughId: null },
  {
    ids: Array.from({ length: AUTHZED_TARGET_CHUNK_SIZE + 1 }, (_, i) => `c${String(i).padStart(3, "0")}`),
    throughId: "z",
  },
]) {
  test(`invalid source page cannot reach the applying callback: ${JSON.stringify(bad).slice(0, 80)}`, async () => {
    const read = vi
      .fn()
      .mockResolvedValue({ ids: [], throughId: "z" })
      .mockResolvedValueOnce({ ids: ["a", "b"], throughId: "z" })
      .mockResolvedValueOnce(bad);
    const apply = vi.fn(async () => true);
    await expect(visitKnowledgeGraphMcpGrantPages("organization", read, apply)).rejects.toMatchObject({
      code: "authzed_projection_invalid_source",
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(["a", "b"]);
  });
}

test("a failed applying callback stops enumeration before another source read", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ids: ["a"], throughId: "z" })
    .mockResolvedValueOnce({ ids: [], throughId: "z" });
  await visitKnowledgeGraphMcpGrantPages("organization", read, async () => false);
  expect(read).toHaveBeenCalledTimes(1);
});
