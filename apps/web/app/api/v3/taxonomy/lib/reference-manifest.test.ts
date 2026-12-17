import { expect, test } from "vitest";
import {
  type JsonObject,
  type JsonValue,
  isJsonObject,
  readBundle,
  requestBodySchema,
  resolvePointer,
} from "@formbricks/api-v3-schemas/testing";

// Each accepted field has an authority. New body fields must be classified before generation.
const BODIES = {
  generateTaxonomyV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management; Hub freezes eligible originals",
  },
  updateTaxonomyAutomationV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    enabled: "sets only the authorized dataset Topic automation policy",
    expectedUpdatedAt:
      "Hub atomically compares the authorized dataset settings timestamp; null expects no stored row",
  },
  resumeTaxonomyJobV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    expectedRevision: "Hub compares the job frozen revision",
    mutationId: "Hub binds one explicit window grant to actor, target and payload",
  },
  refreshTaxonomyV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    treeId: "Hub resolves the reviewed live tree in the authorized dataset",
    expectedRevision: "Hub compares the frozen curation revision",
    mutationId: "Hub binds retry identity to the actor and frozen request",
  },
  removeTaxonomyTopicV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    expectedRevision: "Hub compares the live revision",
    mutationId: "Hub binds retry identity to actor, topic and payload",
  },
  mergeTaxonomyTopicV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    targetId: "Hub resolves a surviving visible topic in the same live tree",
    expectedRevision: "Hub compares the live revision",
    mutationId: "Hub binds retry identity to actor, source and payload",
  },
  moveTaxonomyTopicV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    parentId: "Hub resolves a visible destination parent in the same live tree",
    expectedRevision: "Hub compares the live revision",
    mutationId: "Hub binds retry identity to actor, topic and payload",
  },
  renameTaxonomyTopicV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    label: "bounded user data; affects future matching",
    expectedRevision: "Hub compares the live revision",
    mutationId: "Hub binds retry identity to actor, topic and payload",
  },
  createTaxonomyTopicV3: {
    workspaceId: "current principal must manage workspace",
    datasetId: "currently assigned dataset must grant management",
    parentId: "Hub resolves a visible parent in that tenant's live tree",
    label: "bounded user data",
    expectedRevision: "Hub compares the live revision",
    mutationId: "Hub binds retry identity to actor and payload",
  },
};

const fieldsOf = (document: JsonObject, value: JsonValue, prefix = ""): string[] => {
  if (!isJsonObject(value)) return [];
  if (typeof value.$ref === "string") {
    const referenced = resolvePointer(document, value.$ref);
    if (!referenced) throw new Error(`Missing schema reference ${value.$ref}`);
    return fieldsOf(document, referenced, prefix);
  }
  return [
    ...Object.entries(isJsonObject(value.properties) ? value.properties : {}).flatMap(([key, child]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return [path, ...fieldsOf(document, child, path)];
    }),
    ...["items", "allOf", "anyOf", "oneOf"].flatMap((key) => {
      const inner = value[key];
      return (Array.isArray(inner) ? inner : inner ? [inner] : []).flatMap((child) =>
        fieldsOf(document, child, prefix)
      );
    }),
  ];
};

test("every public Topic write field has classified authority, including nested fields", () => {
  const document = readBundle();
  for (const [operationId, roster] of Object.entries(BODIES)) {
    const body = requestBodySchema(document, operationId);
    expect(body, operationId).toBeDefined();
    const fields = fieldsOf(document, body ?? {});
    expect([...new Set(fields)].sort(), operationId).toEqual(Object.keys(roster).sort());
    expect(
      fields.some((path) => /(^|\.)(tenant_id|tenantId|actor_id|actorId|run_id|runId)$/.test(path))
    ).toBe(false);
  }
});

test("the roster includes every documented public Topic write", () => {
  const document = readBundle();
  const writes = Object.values(isJsonObject(document.paths) ? document.paths : {}).flatMap((path) =>
    Object.entries(isJsonObject(path) ? path : {}).flatMap(([method, operation]) =>
      ["post", "patch", "delete"].includes(method) &&
      isJsonObject(operation) &&
      Array.isArray(operation.tags) &&
      operation.tags.includes("V3 Taxonomy")
        ? [operation.operationId]
        : []
    )
  );
  // Every documented write names its operation; a missing operationId fails here rather than being skipped.
  const operationIds = writes.filter((id): id is string => typeof id === "string");
  expect(operationIds).toHaveLength(writes.length);
  expect(operationIds.sort((a, b) => a.localeCompare(b))).toEqual(
    Object.keys(BODIES).sort((a, b) => a.localeCompare(b))
  );
});
