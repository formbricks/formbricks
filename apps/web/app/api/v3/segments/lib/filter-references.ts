import "server-only";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import {
  type TV3TargetingFilterReference,
  V3_TARGETING_DEVICE_VALUES,
  collectV3TargetingFilterReferences,
} from "@/app/api/v3/surveys/targeting-references";
import { whereAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { PRIVATE_SEGMENT_NESTED_MESSAGE } from "@/modules/ee/contacts/segments/lib/helper";

/**
 * ENG-7746: what a v3 segment write's filters name that must be the contact directory's, as the survey
 * targeting checks it for a survey (`assertV3SurveyTargetingFilterReferences`), from the same walk of the
 * tree (`collectV3TargetingFilterReferences`): an attribute key (or the `userId` person identifier) the
 * directory has, a device the evaluator knows, and a nested segment that is one of the directory's shared
 * segments. The app's editor only ever offers those; over the API each is a 422 `invalid_reference` on
 * the filter's path, all of them in one answer.
 *
 * Only what the write adds is checked against `storedFilters` (none for a create): a key deleted, or a
 * private segment nested, before this rule existed stays saveable, as the app keeps it.
 *
 * Survey ids are not checked here: the shared write rules (`segment-write-rules`) hold them to the
 * caller's workspaces and sight. One query per kind of reference, only when the tree has one.
 */
export async function findV3SegmentFilterReferenceIssues(
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  directoryId: string
): Promise<InvalidParam[]> {
  const stored = new Set(
    collectV3TargetingFilterReferences(storedFilters, "filters").map((ref) => `${ref.kind}:${ref.value}`)
  );
  const added = collectV3TargetingFilterReferences(filters, "filters").filter(
    (ref) => !stored.has(`${ref.kind}:${ref.value}`)
  );
  if (added.length === 0) return [];

  const issue = (reference: TV3TargetingFilterReference, reason: string): InvalidParam => ({
    name: reference.path,
    reason,
    code: "invalid_reference",
    identifier: reference.value,
  });
  const ofKind = (kind: TV3TargetingFilterReference["kind"]) => added.filter((ref) => ref.kind === kind);

  const attributeKeyRefs = ofKind("attributeKey");
  const segmentRefs = ofKind("segment");
  const [attributeKeys, segments] = await Promise.all([
    attributeKeyRefs.length > 0
      ? prisma.contactAttributeKey.findMany({
          where: {
            ...whereAttributeKeysOfDirectory(directoryId),
            key: { in: [...new Set(attributeKeyRefs.map((ref) => ref.value))] },
          },
          select: { key: true },
        })
      : [],
    segmentRefs.length > 0
      ? prisma.segment.findMany({
          where: { directoryId, id: { in: [...new Set(segmentRefs.map((ref) => ref.value))] } },
          select: { id: true, isPrivate: true },
        })
      : [],
  ]);

  const knownKeys = new Set(attributeKeys.map(({ key }) => key));
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]));

  return [
    ...ofKind("unsupportedPersonIdentifier").map((ref) =>
      issue(ref, `Unsupported person identifier '${ref.value}'; only 'userId' is supported`)
    ),
    ...ofKind("invalidDeviceValue").map((ref) =>
      issue(
        ref,
        `Unsupported device '${ref.value}'; expected one of: ${V3_TARGETING_DEVICE_VALUES.join(", ")}`
      )
    ),
    ...attributeKeyRefs
      .filter((ref) => !knownKeys.has(ref.value))
      .map((ref) =>
        issue(ref, `Contact attribute key '${ref.value}' was not found in this contact directory`)
      ),
    ...segmentRefs.flatMap((ref) => {
      const segment = segmentsById.get(ref.value);
      if (!segment) return [issue(ref, `Segment '${ref.value}' was not found in this contact directory`)];
      // ENG-7269: a private segment is one survey's own targeting; nested, that survey's save would change
      // this segment's audience.
      return segment.isPrivate ? [issue(ref, PRIVATE_SEGMENT_NESTED_MESSAGE)] : [];
    }),
  ];
}
