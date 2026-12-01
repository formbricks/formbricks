import "server-only";
import type { TAuthzedRelationship } from "./client";
import { BRAND_KIT_RELATIONS } from "./relationship-map";

/**
 * The relationship set a brand kit implies (ADR-0066). Pure, and free of the client and PostgreSQL, so
 * the projector (`./brand-kit`) and the read-only backfill audit derive the expected set from one place.
 */

/**
 * A kit's projected facts. `workspaceIds` holds the kit's `BrandKitWorkspace` workspaces of its own
 * organization, and only while its availability is Only selected workspaces: selected workspaces are
 * kept while a kit is available in all workspaces, but grant nothing then.
 */
export type TBrandKitProjectionRow = Readonly<{
  availability: "all" | "workspaces";
  id: string;
  organizationId: string;
  workspaceIds: ReadonlyArray<string>;
}>;

const sortedUnique = (ids: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(ids)].sort((left, right) => (left < right ? -1 : Number(left > right)));

/**
 * The exact relationship set a kit row implies.
 *
 * | Fact                                   | Edge                                       |
 * | -------------------------------------- | ------------------------------------------ |
 * | always                                 | `brand_kit#organization@organization:O`    |
 * | `availability = all`                   | `brand_kit:K#all_workspaces@brand_kit:K`   |
 * | `availability = workspaces`, W selected| `brand_kit#workspace@workspace:W`          |
 *
 * The marker and the workspace edges never coexist: switching availability removes one in the same
 * write that adds the other. Cross-tenant guard: the only organization this can name is
 * `row.organizationId`, and `toBrandKitProjectionRow` drops workspaces of any other.
 */
export const expectedBrandKitRelationships = (row: TBrandKitProjectionRow): TAuthzedRelationship[] => {
  const resource = { objectId: row.id, objectType: "brand_kit" } as const;
  const relationships: TAuthzedRelationship[] = [
    {
      relation: BRAND_KIT_RELATIONS.organization,
      resource,
      subject: { objectId: row.organizationId, objectType: "organization" },
    },
  ];

  if (row.availability === "all") {
    relationships.push({ relation: BRAND_KIT_RELATIONS.allWorkspaces, resource, subject: resource });
    return relationships;
  }

  for (const workspaceId of sortedUnique(row.workspaceIds)) {
    relationships.push({
      relation: BRAND_KIT_RELATIONS.workspace,
      resource,
      subject: { objectId: workspaceId, objectType: "workspace" },
    });
  }
  return relationships;
};

/** Narrow a kit's raw rows to its projection row: selected workspaces of its own organization only. */
export const toBrandKitProjectionRow = (
  kit: Readonly<{
    availability: "all" | "workspaces";
    id: string;
    organizationId: string;
    workspaces: ReadonlyArray<
      Readonly<{ workspace: Readonly<{ organizationId: string }>; workspaceId: string }>
    >;
  }>
): TBrandKitProjectionRow => ({
  availability: kit.availability,
  id: kit.id,
  organizationId: kit.organizationId,
  workspaceIds:
    kit.availability === "all"
      ? []
      : sortedUnique(
          kit.workspaces
            .filter(({ workspace }) => workspace.organizationId === kit.organizationId)
            .map(({ workspaceId }) => workspaceId)
        ),
});
