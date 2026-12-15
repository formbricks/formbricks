import { expect, test } from "vitest";
import { prepareKnowledgeGraphUpdate } from "./editor-input";

test("renames historical content above current edit caps without resending or rejecting it", () => {
  const baseline = {
    name: "Historical context",
    updatedAt: "2026-12-08T12:00:00.000Z",
    document: {
      schemaVersion: 1 as const,
      sections: Array.from({ length: 101 }, (_, index) => ({
        id: `historical-${index}`,
        name: "Existing section",
        description: "",
        items: [],
      })),
    },
  };
  expect(
    prepareKnowledgeGraphUpdate(baseline, { name: "Renamed context", document: baseline.document })
  ).toEqual({
    expectedUpdatedAt: "2026-12-08T12:00:00.000Z",
    name: "Renamed context",
  });
});
