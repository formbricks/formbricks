import { describe, expect, test } from "vitest";
import {
  diffBrandKitRelationships,
  expectedBrandKitRelationships,
  groupBrandKitUpdates,
  toBrandKitProjectionRow,
} from "./brand-kit-relationships";

const edge = (relation: string, subjectType: string, subjectId: string, kitId = "kit-1") => ({
  relation,
  resource: { objectId: kitId, objectType: "brand_kit" },
  subject: { objectId: subjectId, objectType: subjectType },
});

describe("expectedBrandKitRelationships (ADR-0068)", () => {
  test("a kit available in all workspaces carries its organization and the self-marker, no workspace edge", () => {
    expect(
      expectedBrandKitRelationships({
        availability: "all",
        id: "kit-1",
        organizationId: "org-1",
        workspaceIds: [],
      })
    ).toEqual([edge("organization", "organization", "org-1"), edge("all_workspaces", "brand_kit", "kit-1")]);
  });

  test("a kit limited to selected workspaces carries one sorted edge per workspace and no marker", () => {
    expect(
      expectedBrandKitRelationships({
        availability: "workspaces",
        id: "kit-1",
        organizationId: "org-1",
        workspaceIds: ["ws-b", "ws-a", "ws-b"],
      })
    ).toEqual([
      edge("organization", "organization", "org-1"),
      edge("workspace", "workspace", "ws-a"),
      edge("workspace", "workspace", "ws-b"),
    ]);
  });
});

describe("toBrandKitProjectionRow", () => {
  test("drops a selected workspace of another organization", () => {
    expect(
      toBrandKitProjectionRow({
        availability: "workspaces",
        id: "kit-1",
        organizationId: "org-1",
        workspaces: [
          { workspace: { organizationId: "org-1" }, workspaceId: "ws-1" },
          { workspace: { organizationId: "org-2" }, workspaceId: "ws-foreign" },
        ],
      })
    ).toEqual({ availability: "workspaces", id: "kit-1", organizationId: "org-1", workspaceIds: ["ws-1"] });
  });

  test("ignores selected workspaces while the kit is available in all workspaces", () => {
    expect(
      toBrandKitProjectionRow({
        availability: "all",
        id: "kit-1",
        organizationId: "org-1",
        workspaces: [{ workspace: { organizationId: "org-1" }, workspaceId: "ws-1" }],
      }).workspaceIds
    ).toEqual([]);
  });
});

describe("diffBrandKitRelationships", () => {
  const workspaces = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => edge("workspace", "workspace", `${prefix}-${index}`));

  test("touches only the missing expected edges and deletes the edges the kit no longer implies", () => {
    const organization = edge("organization", "organization", "org-1");
    const kept = edge("workspace", "workspace", "ws-kept");
    const added = edge("workspace", "workspace", "ws-added");
    const stale = edge("workspace", "workspace", "ws-stale");

    expect(diffBrandKitRelationships([organization, kept, stale], [organization, kept, added])).toEqual([
      { operation: "touch", relationship: added },
      { operation: "delete", relationship: stale },
    ]);
  });

  test("swapping 500 selected workspaces for 500 others fits one write", () => {
    const organization = edge("organization", "organization", "org-1");
    const updates = diffBrandKitRelationships(
      [organization, ...workspaces("old", 500)],
      [organization, ...workspaces("new", 500)]
    );

    expect(updates).toHaveLength(1_000);
    expect(groupBrandKitUpdates(updates, 1_000)).toEqual([updates]);
  });
});

describe("groupBrandKitUpdates", () => {
  const touch = (id: string) => ({
    operation: "touch" as const,
    relationship: edge("workspace", "workspace", id),
  });
  const remove = (id: string) => ({
    operation: "delete" as const,
    relationship: edge("workspace", "workspace", id),
  });

  test("keeps a kit's updates in one group while they fit one write", () => {
    const updates = [touch("a"), remove("b")];
    expect(groupBrandKitUpdates(updates, 2)).toEqual([updates]);
  });

  test("an empty diff writes nothing", () => {
    expect(groupBrandKitUpdates([], 2)).toEqual([]);
  });

  test("splits a diff larger than one write, deletes first, so no step grants more than either side", () => {
    expect(groupBrandKitUpdates([touch("a"), touch("b"), remove("c"), remove("d"), remove("e")], 2)).toEqual([
      [remove("c"), remove("d")],
      [remove("e"), touch("a")],
      [touch("b")],
    ]);
  });
});
