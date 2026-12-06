import { describe, expect, test } from "vitest";
import { KNOWLEDGE_GRAPH_LIMITS, ZKnowledgeGraphDocument } from "./document";

const document = () => ({
  schemaVersion: 1,
  sections: [
    {
      id: "products",
      name: "Products",
      description: "Our products",
      items: [{ id: "checkout", name: "Checkout", description: "The purchase flow" }],
    },
  ],
});

describe("Knowledge Graph content JSON", () => {
  test("round trips context content without identity or access fields", () => {
    expect(ZKnowledgeGraphDocument.parse(JSON.parse(JSON.stringify(document())))).toEqual(document());
    expect(ZKnowledgeGraphDocument.parse({ schemaVersion: 1, sections: [] }).sections).toEqual([]);
  });

  test("rejects identity, access and unknown keys at every depth", () => {
    for (const extra of [
      { id: "another-graph" },
      { organizationId: "another-org" },
      { workspaces: [] },
      { grants: [] },
    ]) {
      expect(ZKnowledgeGraphDocument.safeParse({ ...document(), ...extra }).success).toBe(false);
    }
    const section = document();
    Object.assign(section.sections[0], { grants: [] });
    expect(ZKnowledgeGraphDocument.safeParse(section).success).toBe(false);
    const item = document();
    Object.assign(item.sections[0].items[0], { workspaceId: "workspace" });
    expect(ZKnowledgeGraphDocument.safeParse(item).success).toBe(false);
  });

  test("rejects unsupported versions, duplicate content IDs and NUL text", () => {
    expect(ZKnowledgeGraphDocument.safeParse({ ...document(), schemaVersion: 2 }).success).toBe(false);
    const duplicate = document();
    duplicate.sections[0].items.push({ ...duplicate.sections[0].items[0] });
    expect(ZKnowledgeGraphDocument.safeParse(duplicate).success).toBe(false);
    const nul = document();
    nul.sections[0].items[0].description = "hello\u0000world";
    expect(ZKnowledgeGraphDocument.safeParse(nul).success).toBe(false);
  });

  test("bounds counts, field lengths and complete UTF-8 content", () => {
    expect(
      ZKnowledgeGraphDocument.safeParse({
        schemaVersion: 1,
        sections: Array.from({ length: KNOWLEDGE_GRAPH_LIMITS.sections + 1 }, (_, index) => ({
          id: `section-${index}`,
          name: "Section",
          description: "",
          items: [],
        })),
      }).success
    ).toBe(false);
    const longName = document();
    longName.sections[0].name = "x".repeat(KNOWLEDGE_GRAPH_LIMITS.nameCharacters + 1);
    expect(ZKnowledgeGraphDocument.safeParse(longName).success).toBe(false);
    const large = document();
    large.sections[0].items = Array.from({ length: KNOWLEDGE_GRAPH_LIMITS.itemsPerSection }, (_, index) => ({
      id: `item-${index}`,
      name: "Product",
      description: "界".repeat(KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters),
    }));
    const result = ZKnowledgeGraphDocument.safeParse(large);
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.some((issue) => issue.message.includes("bytes"))).toBe(true);
  });
});
