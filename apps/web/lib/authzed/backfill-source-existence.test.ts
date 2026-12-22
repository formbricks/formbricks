import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
import type { TAuthzedSourceRef } from "./backfill-diff";
import { findMissingSourceRefs } from "./backfill-source-existence";

vi.mock("server-only", () => ({}));
vi.mock("./knowledge-graph", () => ({
  readKnowledgeGraphProjectionReferences: () => Promise.resolve({ graphs: [], organizationIds: [] }),
}));

describe("findMissingSourceRefs", () => {
  test("answers an empty list without querying", async () => {
    await expect(findMissingSourceRefs([])).resolves.toEqual([]);
    expect(prisma.apiKey.findMany).not.toHaveBeenCalled();
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  // A kind added to the ref union without a lookup here would otherwise read as absent, and a pruning
  // run would delete its relationships.
  test("refuses a source kind it has no lookup for", async () => {
    const refs = [{ kind: "bogus" }] as unknown as TAuthzedSourceRef[];

    await expect(findMissingSourceRefs(refs)).rejects.toThrow("Unhandled source reference kind");
  });
});
