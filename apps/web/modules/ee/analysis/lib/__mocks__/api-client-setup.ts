import { afterEach, vi } from "vitest";

export const parseBody = ([, init]: Parameters<typeof fetch>): unknown => {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body);
};

export const resource = {
  id: "clch000000000000000000001",
  workspaceId: "clws000000000000000000001",
  datasetId: "clds000000000000000000001",
  name: "NPS",
  type: "bar" as const,
  query: { measures: ["FeedbackRecords.npsScore"] },
  config: { showLegend: true },
  creator: { name: "Ada" },
  dashboards: [{ id: "cldb000000000000000000001", name: "Event" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
});
