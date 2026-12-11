import { expect, test } from "vitest";
import {
  type TKnowledgeGraphCredentialAccess,
  prepareKnowledgeGraphCredentialUpdate,
} from "./credential-editor";

test("a capability-only edit preserves an existing selection above current bulk-edit caps", () => {
  const baseline: TKnowledgeGraphCredentialAccess = {
    updatedAt: "2026-12-08T14:00:00.000Z",
    canCreate: false,
    grants: Array.from({ length: 101 }, (_, index) => ({
      graphId: `cgraphtest0000000000${index.toString().padStart(3, "0")}`,
      permission: "read",
    })),
    nextCursor: null,
  };
  expect(
    prepareKnowledgeGraphCredentialUpdate(baseline, { canCreate: true, grants: baseline.grants })
  ).toEqual({
    expectedUpdatedAt: "2026-12-08T14:00:00.000Z",
    canCreate: true,
  });
});

const saved: TKnowledgeGraphCredentialAccess = {
  updatedAt: "2026-12-08T14:00:00.000Z",
  canCreate: true,
  nextCursor: null,
  grants: [
    { graphId: "cgraphtest00000000000001", permission: "read" },
    { graphId: "cgraphtest00000000000002", permission: "read" },
  ],
};

test("does not send an update for a reordered, unchanged selection", () => {
  expect(
    prepareKnowledgeGraphCredentialUpdate(saved, { canCreate: true, grants: [...saved.grants].reverse() })
  ).toBeNull();
});

test("can revoke creation and change explicit graph access using the same saved version", () => {
  expect(
    prepareKnowledgeGraphCredentialUpdate(saved, {
      canCreate: false,
      grants: [{ graphId: "cgraphtest00000000000002", permission: "manage" }],
    })
  ).toEqual({
    expectedUpdatedAt: "2026-12-08T14:00:00.000Z",
    canCreate: false,
    grants: [{ graphId: "cgraphtest00000000000002", permission: "manage" }],
  });
});

test("refuses a duplicate selection that could otherwise look unchanged", () => {
  expect(() =>
    prepareKnowledgeGraphCredentialUpdate(saved, {
      canCreate: true,
      grants: [
        { graphId: "cgraphtest00000000000001", permission: "read" },
        { graphId: "cgraphtest00000000000001", permission: "read" },
      ],
    })
  ).toThrow();
});

test("refuses a replacement when the saved grant selection was only partially read", () => {
  const baseline: TKnowledgeGraphCredentialAccess = {
    updatedAt: "2026-12-08T14:00:00.000Z",
    canCreate: false,
    grants: [{ graphId: "cgraphtest00000000000001", permission: "read" }],
    nextCursor: "remaining-grants",
  };
  expect(() => prepareKnowledgeGraphCredentialUpdate(baseline, { canCreate: false, grants: [] })).toThrow(
    "Incomplete Knowledge Graph grant selection"
  );
  expect(
    prepareKnowledgeGraphCredentialUpdate(baseline, { canCreate: true, grants: baseline.grants })
  ).toEqual({
    expectedUpdatedAt: "2026-12-08T14:00:00.000Z",
    canCreate: true,
  });
});
