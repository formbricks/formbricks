import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";
import { type TKnowledgeGraphFormData, getKnowledgeGraphFormSchema } from "./graph-form";

const t = ((key: string) => key) as TFunction;
const schema = getKnowledgeGraphFormSchema(t);

const item = (id: string, name = "Item") => ({ id, name, description: "" });
const form = (overrides: Partial<TKnowledgeGraphFormData> = {}): TKnowledgeGraphFormData => ({
  name: "Retail stores",
  workspaceIds: [],
  document: {
    schemaVersion: 1,
    sections: [{ id: "s1", name: "Brands", description: "", items: [item("i1")] }],
  },
  ...overrides,
});

/** Each issue as "path: message", so a test names the field an error lands on. */
const issues = (data: TKnowledgeGraphFormData) => {
  const result = schema.safeParse(data);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

describe("getKnowledgeGraphFormSchema", () => {
  test("accepts a named graph with named sections and items", () => {
    expect(issues(form())).toEqual([]);
  });

  test("puts a blank name on the field it belongs to, NEL counting as blank", () => {
    expect(issues(form({ name: " \u0085 " }))).toEqual(["name: knowledge_graphs.error_name_required"]);
    expect(
      issues(
        form({
          document: {
            schemaVersion: 1,
            sections: [{ id: "s1", name: "", description: "", items: [item("i1", " ")] }],
          },
        })
      )
    ).toEqual([
      "document.sections.0.name: knowledge_graphs.error_section_name_required",
      "document.sections.0.items.0.name: knowledge_graphs.error_item_name_required",
    ]);
  });

  test("measures a name after trimming, as the server does", () => {
    const max = KNOWLEDGE_GRAPH_LIMITS.nameCharacters;
    expect(issues(form({ name: ` ${"a".repeat(max)} ` }))).toEqual([]);
    expect(issues(form({ name: "a".repeat(max + 1) }))).toEqual(["name: knowledge_graphs.error_too_long"]);
  });

  test("flags more items than a graph can hold on the section list", () => {
    const perSection = KNOWLEDGE_GRAPH_LIMITS.itemsPerSection;
    const sectionCount = Math.ceil((KNOWLEDGE_GRAPH_LIMITS.totalItems + 1) / perSection);
    const sections = Array.from({ length: sectionCount }, (_, s) => ({
      id: `s${s}`,
      name: `Section ${s}`,
      description: "",
      items: Array.from({ length: perSection }, (_item, i) => item(`s${s}-i${i}`)),
    }));
    expect(issues(form({ document: { schemaVersion: 1, sections } }))).toEqual([
      "document.sections: knowledge_graphs.error_too_many_items",
    ]);
    // One section fewer is exactly the limit.
    expect(issues(form({ document: { schemaVersion: 1, sections: sections.slice(0, -1) } }))).toEqual([]);
  });
});
