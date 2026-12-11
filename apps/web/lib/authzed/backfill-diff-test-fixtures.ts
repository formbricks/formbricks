import type { TAuthzedRelationship } from "./client";

export const {
  findMismatchedPermissionRelations,
  getManagedResourceTypes,
  getOrganizationScopedResourceTypes,
  isUnprojectedResourceType,
  summarizeObservation,
  toSourceRef,
} = await import("./backfill-diff");

export type { TAuthzedRelationship } from "./client";

const tuple = (
  resourceType: string,
  resourceId: string,
  relation: string,
  subjectType: string,
  subjectId: string,
  subjectRelation?: string
): TAuthzedRelationship => ({
  relation,
  resource: { objectId: resourceId, objectType: resourceType },
  subject: {
    objectId: subjectId,
    objectType: subjectType,
    ...(subjectRelation ? { relation: subjectRelation } : {}),
  },
});

export { tuple };
