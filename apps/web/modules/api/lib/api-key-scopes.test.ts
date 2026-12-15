import { describe, expect, test } from "vitest";
import { getApiKeyKnowledgeGraphScopes } from "./api-key-scopes";

const access = (knowledgeGraphs?: { read: boolean; write: boolean }) => ({
  organizationAccess: { accessControl: { read: false, write: false }, knowledgeGraphs },
});

describe("getApiKeyKnowledgeGraphScopes", () => {
  test("gives no scopes to a key without Knowledge Graphs access", () => {
    expect(getApiKeyKnowledgeGraphScopes(access())).toEqual([]);
    expect(getApiKeyKnowledgeGraphScopes(access({ read: false, write: false }))).toEqual([]);
  });

  test("gives read to a key with Knowledge Graphs read", () => {
    expect(getApiKeyKnowledgeGraphScopes(access({ read: true, write: false }))).toEqual([
      "knowledgeGraphs:read",
    ]);
  });

  test("gives read and write to a key with Knowledge Graphs write, read or not", () => {
    for (const read of [true, false]) {
      expect(getApiKeyKnowledgeGraphScopes(access({ read, write: true }))).toEqual([
        "knowledgeGraphs:read",
        "knowledgeGraphs:write",
      ]);
    }
  });

  test("never takes Knowledge Graphs access from Access control", () => {
    expect(
      getApiKeyKnowledgeGraphScopes({
        organizationAccess: { accessControl: { read: true, write: true } },
      })
    ).toEqual([]);
  });
});
