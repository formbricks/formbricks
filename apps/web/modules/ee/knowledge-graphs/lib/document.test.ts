import { describe, expect, test } from "vitest";
import { KNOWLEDGE_GRAPH_LIMITS, ZKnowledgeGraphDocument, ZKnowledgeGraphName } from "./document";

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
  test("rejects names made only of whitespace recognized by Hub, including Unicode NEL", () => {
    for (const name of ["\u0085", "\t \u0085\u00a0\u2028"]) {
      expect(ZKnowledgeGraphName.safeParse(name).success).toBe(false);
      const section = document();
      section.sections[0].name = name;
      expect(ZKnowledgeGraphDocument.safeParse(section).success).toBe(false);
      const item = document();
      item.sections[0].items[0].name = name;
      expect(ZKnowledgeGraphDocument.safeParse(item).success).toBe(false);
    }
    const valid = document();
    valid.sections[0].items[0].name = "Customer\u0085Success";
    expect(ZKnowledgeGraphDocument.safeParse(valid).success).toBe(true);
  });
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
  test("normalizes names before measuring the complete canonical document budget", () => {
    const content = {
      schemaVersion: 1,
      sections: Array.from({ length: 100 }, (_, section) => ({
        id: `section-${section}`,
        name: " ".repeat(199) + "X",
        description: "",
        items: Array.from({ length: 19 }, (_item, item) => ({
          id: `item-${section}-${item}`,
          name: " ".repeat(199) + "Y",
          description: "",
        })),
      })),
    };
    expect(new TextEncoder().encode(JSON.stringify(content)).byteLength).toBeGreaterThan(
      KNOWLEDGE_GRAPH_LIMITS.documentBytes
    );
    const normalized = ZKnowledgeGraphDocument.parse(content);
    expect(normalized.sections[0].name).toBe("X");
    expect(normalized.sections[0].items[0].name).toBe("Y");
    expect(new TextEncoder().encode(JSON.stringify(normalized)).byteLength).toBeLessThanOrEqual(
      KNOWLEDGE_GRAPH_LIMITS.documentBytes
    );
  });
  test("rejects lone surrogate code units before PostgreSQL or context delivery", () => {
    expect(ZKnowledgeGraphName.safeParse("Invalid \ud800").success).toBe(false);
    expect(ZKnowledgeGraphName.safeParse("Valid \ud83d\ude00").success).toBe(true);
    for (const field of ["id", "name", "description"] as const) {
      const content = document();
      content.sections[0].items[0][field] = "Invalid \udc00";
      expect(ZKnowledgeGraphDocument.safeParse(content).success, field).toBe(false);
    }
  });
});
