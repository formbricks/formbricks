// @vitest-environment node
import { expect, test, vi } from "vitest";
import { readKnowledgeGraphContentFile, serializeKnowledgeGraphContentFile } from "./content-file";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";

test("reads portable UTF-8 business context without depending on the filename or MIME hint", async () => {
  const file = new File(
    [
      '{"schemaVersion":1,"sections":[{"id":"products","name":"商品","description":"事業の用語","items":[{"id":"account","name":"Account","description":"Customer sign-in 🚀"}]}]}',
    ],
    "context.bin",
    { type: "application/octet-stream" }
  );
  await expect(readKnowledgeGraphContentFile(file)).resolves.toEqual({
    schemaVersion: 1,
    sections: [
      {
        id: "products",
        name: "商品",
        description: "事業の用語",
        items: [{ id: "account", name: "Account", description: "Customer sign-in 🚀" }],
      },
    ],
  });
});

test("exports portable content from a saved resource without graph, organization or access metadata", () => {
  const resource = {
    id: "private-graph-id",
    organizationId: "private-organization-id",
    revision: 7,
    name: "Private graph name",
    credentialIds: ["private-credential-id"],
    document: {
      schemaVersion: 1 as const,
      sections: [{ id: "products", name: "Products", description: "Business terminology", items: [] }],
    },
  };
  expect(serializeKnowledgeGraphContentFile(resource)).toBe(
    '{"schemaVersion":1,"sections":[{"id":"products","name":"Products","description":"Business terminology","items":[]}]}'
  );
});

test("accepts the raw file byte limit and rejects one extra byte before reading", async () => {
  const json = '{"schemaVersion":1,"sections":[]}';
  const atLimit = new File(
    [json, " ".repeat(KNOWLEDGE_GRAPH_LIMITS.importFileBytes - json.length)],
    "context.json"
  );
  await expect(readKnowledgeGraphContentFile(atLimit)).resolves.toEqual({ schemaVersion: 1, sections: [] });
  const oversized = new File([atLimit, " "], "context.json");
  const read = vi.spyOn(oversized, "arrayBuffer");
  await expect(readKnowledgeGraphContentFile(oversized)).rejects.toMatchObject({ code: "file_limit" });
  expect(read).not.toHaveBeenCalled();
});

test.each([
  { bytes: '{"schemaVersion":1,"sections":[PRIVATE-CONTEXT-CANARY', label: "malformed JSON" },
  { bytes: new Uint8Array([0xc3, 0x28]), label: "malformed UTF-8" },
  {
    bytes: '{"schemaVersion":1,"sections":[],"credentialId":"PRIVATE-CREDENTIAL-CANARY"}',
    label: "authority metadata",
  },
])("reports invalid imports without exposing their content: $label", async ({ bytes }) => {
  const file = new File([bytes], "context.json");
  await expect(readKnowledgeGraphContentFile(file)).rejects.toMatchObject({
    code: "invalid_content",
    message: "invalid_content",
  });
});
