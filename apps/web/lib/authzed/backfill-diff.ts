import "server-only";
import { byCodeUnit, relationshipKey, sourceRefKey } from "./backfill-diff-keys";
import { toParentEdge } from "./backfill-diff-parents";
import { isUnprojectedResourceType, toSourceRef } from "./backfill-diff-resolvers";
import {
  type TAuthzedObservationSummary,
  type TAuthzedParentEdge,
  type TAuthzedRelationshipRef,
  type TAuthzedSourceRef,
} from "./backfill-diff-types";
import type { TAuthzedRelationship } from "./client";

/**
 * Source records PostgreSQL holds that SpiceDB has no relationship for.
 *
 * The other half of the drift picture. Without it a report can only find *stale* relationships, so an
 * entirely empty SpiceDB reads as clean against a fully populated PostgreSQL — which is precisely the
 * state the backfill exists to fix.
 *
 * Deliberately a set difference over source *records*, not over relationships. It answers "is this
 * record projected at all?" and **not** "is it projected with the right relation": a membership stored
 * as `owner` in PostgreSQL but `member` in SpiceDB appears on neither side of this diff, because both
 * map to the same record. Converging a relation is what applying does unconditionally by writing the
 * current value; detecting a wrong one would mean rebuilding every expected relationship here, which is
 * the projectors' job and not worth duplicating.
 */
export const findUnprojectedSourceRefs = (
  expected: ReadonlyArray<TAuthzedSourceRef>,
  observed: ReadonlyArray<TAuthzedSourceRef>
): ReadonlyArray<TAuthzedSourceRef> => {
  const observedKeys = new Set(observed.map(sourceRefKey));
  const unprojected = new Map<string, TAuthzedSourceRef>();

  for (const ref of expected) {
    const key = sourceRefKey(ref);
    if (!observedKeys.has(key)) {
      unprojected.set(key, ref);
    }
  }

  return [...unprojected.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, ref]) => ref);
};

const toRelationshipRef = (relationship: TAuthzedRelationship): TAuthzedRelationshipRef => ({
  objectId: relationship.resource.objectId,
  objectType: relationship.resource.objectType,
  relation: relationship.relation,
});

const onlyValue = (values: ReadonlySet<string> | undefined): string | undefined => {
  if (values?.size !== 1) {
    return undefined;
  }

  return values.values().next().value;
};

/**
 * Classify an observation and collect the source records it implies.
 *
 * Deduplicated and deterministically ordered so a run is reproducible and two runs over unchanged
 * state produce identical output.
 */
export const summarizeObservation = (
  relationships: ReadonlyArray<TAuthzedRelationship>
): TAuthzedObservationSummary => {
  const sourceRefs = new Map<string, TAuthzedSourceRef>();
  const managedRelationships = new Map<string, TAuthzedRelationship>();
  const unmanaged = new Map<string, TAuthzedRelationshipRef>();
  const parentEdges = new Map<string, TAuthzedParentEdge>();
  let ignored = 0;

  const assignmentDirectories = new Map<string, Set<string>>();
  const assignmentWorkspaces = new Map<string, Set<string>>();
  for (const { relation, resource, subject } of relationships) {
    if (resource.objectType === "feedback_directory" && relation === "assignment") {
      const directories = assignmentDirectories.get(subject.objectId) ?? new Set<string>();
      directories.add(resource.objectId);
      assignmentDirectories.set(subject.objectId, directories);
    } else if (resource.objectType === "feedback_directory_assignment" && relation === "directory") {
      const directories = assignmentDirectories.get(resource.objectId) ?? new Set<string>();
      directories.add(subject.objectId);
      assignmentDirectories.set(resource.objectId, directories);
    } else if (resource.objectType === "feedback_directory_assignment" && relation === "workspace") {
      const workspaces = assignmentWorkspaces.get(resource.objectId) ?? new Set<string>();
      workspaces.add(subject.objectId);
      assignmentWorkspaces.set(resource.objectId, workspaces);
    }
  }

  for (const relationship of relationships) {
    if (isUnprojectedResourceType(relationship.resource.objectType)) {
      ignored++;
      continue;
    }

    const parentEdge = toParentEdge(relationship);
    if (parentEdge) {
      parentEdges.set(JSON.stringify(parentEdge), parentEdge);
    }

    const sourceRef = toSourceRef(relationship);
    if (sourceRef) {
      const enrichedSourceRef = (() => {
        if (sourceRef.kind !== "feedbackDirectoryAssignment") {
          return sourceRef;
        }

        const feedbackDirectoryId = onlyValue(assignmentDirectories.get(sourceRef.assignmentId));
        const workspaceId = onlyValue(assignmentWorkspaces.get(sourceRef.assignmentId));

        return {
          ...sourceRef,
          ...(feedbackDirectoryId ? { feedbackDirectoryId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        };
      })();
      sourceRefs.set(sourceRefKey(enrichedSourceRef), enrichedSourceRef);
      managedRelationships.set(relationshipKey(relationship), relationship);
      continue;
    }

    const ref = toRelationshipRef(relationship);
    unmanaged.set(JSON.stringify(ref), ref);
  }

  return {
    ignored,
    managedRelationships: [...managedRelationships.entries()]
      .sort(([left], [right]) => byCodeUnit(left, right))
      .map(([, relationship]) => relationship),
    parentEdges: [...parentEdges.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, edge]) => edge),
    sourceRefs: [...sourceRefs.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, ref]) => ref),
    unmanaged: [...unmanaged.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, ref]) => ref),
  };
};

export {
  type TAuthzedRelationshipRef,
  type TAuthzedSourceRef,
  type TAuthzedObservationSummary,
  type TAuthzedPermissionMismatch,
  type TAuthzedParentEdge,
  type TAuthzedOrganizationParentEdge,
  type TAuthzedSurveyWorkspaceEdge,
  type TAuthzedDashboardPageParentEdge,
} from "./backfill-diff-types";

export {
  isUnprojectedResourceType,
  getManagedResourceTypes,
  SURVEY_SCOPED_RESOURCE_TYPES,
  getOrganizationScopedResourceTypes,
  toSourceRef,
} from "./backfill-diff-resolvers";

export { sourceRefKey } from "./backfill-diff-keys";

export { findMismatchedPermissionRelations } from "./backfill-diff-permissions";
