import { describe, expect, test } from "vitest";
import { expectedBrandKitRelationships, toBrandKitProjectionRow } from "./brand-kit-relationships";

const edge = (relation: string, subjectType: string, subjectId: string, kitId = "kit-1") => ({
  relation,
  resource: { objectId: kitId, objectType: "brand_kit" },
  subject: { objectId: subjectId, objectType: subjectType },
});

describe("expectedBrandKitRelationships (ADR-0066)", () => {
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
