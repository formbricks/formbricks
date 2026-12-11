import { describe, expect, test } from "vitest";
import {
  getMcpGrantPermissionsForScopes,
  getUnconsentedMcpGrantPermissions,
  parseRequestedMcpGrant,
} from "./grant";

describe("Knowledge Graph consent", () => {
  test("offers a separate read or write ceiling and requires an explicit user choice", () => {
    expect(getMcpGrantPermissionsForScopes(["knowledgeGraphs:read"])).toEqual({ knowledgeGraphs: "read" });
    expect(getMcpGrantPermissionsForScopes(["knowledgeGraphs:write"])).toEqual({ knowledgeGraphs: "write" });
    expect(getUnconsentedMcpGrantPermissions(["knowledgeGraphs:read", "knowledgeGraphs:write"])).toEqual({});
    expect(parseRequestedMcpGrant({ permissions: { knowledgeGraphs: "read" } })).toEqual({
      permissions: { knowledgeGraphs: "read" },
    });
  });

  test("existing workspace and data scope families confer no Knowledge Graph consent", () => {
    expect(
      getMcpGrantPermissionsForScopes([
        "surveys:write",
        "feedbackRecords:write",
        "dashboards:write",
        "organization:read",
      ])
    ).not.toHaveProperty("knowledgeGraphs");
  });
});
