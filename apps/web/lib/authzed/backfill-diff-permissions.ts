import "server-only";
import { byCodeUnit, relationshipKey, sourceRefKey } from "./backfill-diff-keys";
import { PARENT_RELATION, toSourceRef } from "./backfill-diff-resolvers";
import { type TAuthzedPermissionMismatch, type TAuthzedSourceRef } from "./backfill-diff-types";
import type { TAuthzedRelationship } from "./client";
import { DASHBOARD_PAGE_RELATIONS, DASHBOARD_RELATIONS, SURVEY_RELATIONS } from "./relationship-map";

const relationNames = (relationships: ReadonlyArray<TAuthzedRelationship>): ReadonlyArray<string> =>
  [...new Set(relationships.map(({ relation }) => relation))].sort(byCodeUnit);

/**
 * Whether a relationship only asserts ownership, which `findMismatchedParentEdges` verifies instead:
 * every `#organization` parent edge, a survey's or dashboard's `#workspace` edge, and a page's
 * `#dashboard` edge. Not `#shared_workspace` or `#open_on` — those encode visibility and page limits, so
 * a survey or page whose access drifted must show up as a permission mismatch.
 */
const isParentRelationship = ({ relation, resource }: TAuthzedRelationship): boolean =>
  relation === PARENT_RELATION ||
  (resource.objectType === "survey" && relation === SURVEY_RELATIONS.workspace) ||
  (resource.objectType === "dashboard" && relation === DASHBOARD_RELATIONS.workspace) ||
  (resource.objectType === "dashboard_page" && relation === DASHBOARD_PAGE_RELATIONS.dashboard);

/**
 * Find source records that exist on both sides but carry a different exact permission relation set.
 *
 * Parent edges are compared by relation only: which parent they point at is verified by
 * `findMismatchedParentEdges`, which can distinguish an absent row from a cross-tenant parent, but that
 * check only sees edges that exist. So a source that kept its other edges but lost a parent edge (a page
 * that kept `limited_team` but lost `dashboard`) is reported here, with the missing parent relation among
 * its expected relations. Everything else is compared as a full relationship tuple, so an API key with two
 * independent organization flags and a role ladder with one selected value are both handled without
 * special cases.
 */
export const findMismatchedPermissionRelations = (
  expected: ReadonlyArray<TAuthzedRelationship>,
  observed: ReadonlyArray<TAuthzedRelationship>
): ReadonlyArray<TAuthzedPermissionMismatch> => {
  type TRelationshipGroup = {
    parentRelations: Set<string>;
    permissionRelationships: TAuthzedRelationship[];
    source: TAuthzedSourceRef;
  };

  const groupBySource = (
    relationships: ReadonlyArray<TAuthzedRelationship>
  ): ReadonlyMap<string, TRelationshipGroup> => {
    const groups = new Map<string, TRelationshipGroup>();

    for (const relationship of relationships) {
      const source = toSourceRef(relationship);
      if (!source) {
        continue;
      }

      const key = sourceRefKey(source);
      const group = groups.get(key) ?? { parentRelations: new Set(), permissionRelationships: [], source };
      if (isParentRelationship(relationship)) {
        group.parentRelations.add(relationship.relation);
      } else {
        group.permissionRelationships.push(relationship);
      }
      groups.set(key, group);
    }

    return groups;
  };

  const expectedGroups = groupBySource(expected);
  const observedGroups = groupBySource(observed);
  const mismatches: Array<readonly [string, TAuthzedPermissionMismatch]> = [];

  for (const [sourceKey, expectedGroup] of expectedGroups) {
    const observedGroup = observedGroups.get(sourceKey);
    // A wholly absent source is reported as `missing`, not duplicated as a permission mismatch.
    if (!observedGroup) {
      continue;
    }

    const expectedKeys = expectedGroup.permissionRelationships.map(relationshipKey).sort(byCodeUnit);
    const observedKeys = observedGroup.permissionRelationships.map(relationshipKey).sort(byCodeUnit);
    const missingParentRelations = [...expectedGroup.parentRelations].filter(
      (relation) => !observedGroup.parentRelations.has(relation)
    );
    if (
      JSON.stringify(expectedKeys) === JSON.stringify(observedKeys) &&
      missingParentRelations.length === 0
    ) {
      continue;
    }

    mismatches.push([
      sourceKey,
      {
        expectedRelations: [
          ...new Set([...relationNames(expectedGroup.permissionRelationships), ...missingParentRelations]),
        ].sort(byCodeUnit),
        observedRelations: relationNames(observedGroup.permissionRelationships),
        source: expectedGroup.source,
      },
    ]);
  }

  mismatches.sort(([left], [right]) => byCodeUnit(left, right));
  return mismatches.map(([, mismatch]) => mismatch);
};
