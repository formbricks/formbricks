import { vi } from "vitest";
import { TBaseFilter, TBaseFilters, TSegmentFilter } from "@formbricks/types/segment";
import { isResourceFilter } from "../utils";

// Mock createId
vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(),
}));

// Helper function to create a mock filter
export const createMockFilter = (
  id: string,
  type: "attribute" | "person" | "segment" | "device"
): TSegmentFilter => {
  const base = {
    id,
    root: { type },
    qualifier: { operator: "equals" as const },
    value: "someValue",
  };
  if (type === "attribute") {
    return { ...base, root: { type, contactAttributeKey: "email" } };
  }
  if (type === "person") {
    return { ...base, root: { type, personIdentifier: "userId" } };
  }
  if (type === "segment") {
    return {
      ...base,
      root: { type, segmentId: "seg1" },
      qualifier: { operator: "userIsIn" as const },
      value: "seg1",
    };
  }
  if (type === "device") {
    return { ...base, root: { type, deviceType: "desktop" }, value: "desktop" };
  }
  throw new Error("Invalid filter type");
};

// Helper function to create a base filter structure
export const createBaseFilter = (
  resource: TSegmentFilter | TBaseFilters,
  connector: "and" | "or" | null = "and",
  id?: string
): TBaseFilter => ({
  id: id ?? (isResourceFilter(resource) ? resource.id : `group-${crypto.randomUUID()}`), // Use filter ID or UUID for group
  connector,
  resource,
});
