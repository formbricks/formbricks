import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { whereAttributeKeysOfWorkspace } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import {
  PRIVATE_SEGMENT_NESTED_MESSAGE,
  getSurveyIdsReadBySegments,
} from "@/modules/ee/contacts/segments/lib/helper";
import { PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  ALL_SEGMENT_SURVEY_REFS,
  getExistingWorkspaceSurveyIds,
  getSegments,
  isNestedByAnotherSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import type { TV3SurveyTargeting, TV3SurveyTargetingFilters } from "./schemas";
import {
  type TV3TargetingFilterReference,
  V3_TARGETING_DEVICE_VALUES,
  collectV3TargetingFilterReferences,
} from "./targeting-references";

type TV3SurveyFilters = TV3SurveyTargetingFilters;

/** Shared message for the (enterprise) contacts/targeting entitlement, thrown with caller-specific error classes. */
export const V3_CONTACTS_NOT_ENABLED_MESSAGE =
  "Contact targeting (segments) is not enabled for this organization. Upgrade to target app surveys by contact attributes.";

/**
 * Resolve whether contact targeting (the enterprise Contacts feature) is enabled for a workspace's
 * organization. Returns the resolved org id alongside the flag so each caller can throw its own typed
 * permission error (create vs patch surface differently). `resolvedOrganizationId` is null when the
 * organization cannot be resolved.
 */
export async function resolveV3ContactsEntitlement(
  workspaceId: string,
  organizationId?: string
): Promise<{ resolvedOrganizationId: string | null; isContactsEnabled: boolean }> {
  const resolvedOrganizationId =
    organizationId ?? (await getOrganizationByWorkspaceId(workspaceId))?.id ?? null;
  if (!resolvedOrganizationId) {
    return { resolvedOrganizationId: null, isContactsEnabled: false };
  }

  const isContactsEnabled = await getIsContactsEnabled(resolvedOrganizationId);
  return { resolvedOrganizationId, isContactsEnabled };
}

/**
 * Order-insensitive deep equality for JSON values. Object keys are compared by name (order does not
 * matter); arrays are compared positionally (filter order is meaningful). Used to detect whether a
 * patch actually changes the targeting filters so the contacts entitlement gate and segment write
 * only run on real changes.
 */
function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => jsonDeepEqual(item, b[index]));
  }
  if (typeof a === "object") {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    return aKeys.every((key) => Object.hasOwn(bRecord, key) && jsonDeepEqual(aRecord[key], bRecord[key]));
  }
  return false;
}

export function areV3SurveyTargetingFiltersEqual(a: unknown, b: unknown): boolean {
  return jsonDeepEqual(a ?? [], b ?? []);
}

/**
 * What a patch's targeting changes on the stored survey (ENG-7746): nothing, the survey's own filters, or
 * the saved segment it is targeted with. Sending the segment the survey already has, or filters equal to
 * the ones stored, changes nothing, so a round-tripped GET never needs the entitlement or writes.
 */
export type TV3SurveyTargetingChange =
  | { kind: "none" }
  | { kind: "filters"; filters: TV3SurveyFilters }
  | { kind: "segment"; segmentId: string };

export function getV3SurveyTargetingChange(
  currentSurvey: Pick<TSurvey, "segment">,
  targeting: TV3SurveyTargeting | undefined
): TV3SurveyTargetingChange {
  if (targeting && "segmentId" in targeting) {
    return targeting.segmentId === currentSurvey.segment?.id
      ? { kind: "none" }
      : { kind: "segment", segmentId: targeting.segmentId };
  }
  const filters = targeting?.filters ?? [];
  return areV3SurveyTargetingFiltersEqual(currentSurvey.segment?.filters ?? [], filters)
    ? { kind: "none" }
    : { kind: "filters", filters };
}

const segmentTargetIssue = (segmentId: string, reason: string): V3SurveyReferenceValidationError =>
  new V3SurveyReferenceValidationError([
    { name: "targeting.segmentId", reason, code: "invalid_reference", identifier: segmentId },
  ]);

/** The same refusal for a segment that doesn't exist, belongs to another contact directory, or is hidden. */
const segmentNotInDirectory = (segmentId: string): V3SurveyReferenceValidationError =>
  segmentTargetIssue(segmentId, `Segment '${segmentId}' was not found in this survey's contact directory`);

/**
 * ENG-7746: the checks for targeting a survey at a saved segment, the rules of "Load segment" in the app
 * (`PUT /api/internal/surveys/{surveyId}/segment`). The segment must be one of the contact directory the
 * survey's workspace uses (decision 24) — another directory's, or one that doesn't exist, is not found —
 * and shared: a private segment is another survey's own targeting (ENG-6957). The caller must see every
 * survey its filters read (ENG-6870), the check the app applies, through the same function. The caller
 * already holds `survey.write` on this survey, which is all a survey's own targeting needs (ENG-7269):
 * attaching changes no other survey. Each refusal is a 422 `invalid_reference` on `targeting.segmentId`.
 *
 * Returns the directory checked against; the write repeats the checks under locks
 * ({@link lockV3SurveySegmentTarget}).
 */
export async function assertV3SurveySegmentTarget({
  workspaceId,
  segmentId,
  actor,
}: {
  workspaceId: string;
  segmentId: string;
  actor: TSurveyActorContext;
}): Promise<{ directoryId: string }> {
  const directoryId = await getWorkspaceContactDirectoryId(workspaceId);
  const segment = directoryId
    ? await prisma.segment.findFirst({
        where: { id: segmentId, directoryId },
        select: { id: true, isPrivate: true, filters: true, surveys: { select: { id: true } } },
      })
    : null;
  if (!directoryId || !segment) throw segmentNotInDirectory(segmentId);

  try {
    await assertActorCanTargetWithSegment(
      actor,
      {
        id: segment.id,
        isPrivate: segment.isPrivate,
        filters: segment.filters as TBaseFilters,
        surveys: segment.surveys.map((survey) => survey.id),
      },
      workspaceId
    );
  } catch (error) {
    if (error instanceof ResourceNotFoundError) throw segmentNotInDirectory(segmentId);
    if (error instanceof InvalidInputError) throw segmentTargetIssue(segmentId, error.message);
    throw error;
  }

  if (segment.isPrivate) {
    throw segmentTargetIssue(
      segmentId,
      "A survey can only be targeted at a shared segment; this one is another survey's own targeting"
    );
  }
  return { directoryId };
}

/**
 * ENG-7746: inside the write's transaction, holds the workspace on the directory the checks used and the
 * segment as a shared segment of it, until the survey is connected. An unlink of the workspace, or a delete
 * of the segment, waits for the commit; one that landed since the checks refuses the write the same way.
 */
export async function lockV3SurveySegmentTarget(
  tx: Prisma.TransactionClient,
  { workspaceId, segmentId, directoryId }: { workspaceId: string; segmentId: string; directoryId: string }
): Promise<void> {
  const directory = await lockWorkspaceDirectory(tx, workspaceId);
  const segment =
    directory?.id === directoryId
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Segment"
          WHERE "id" = ${segmentId} AND "directoryId" = ${directoryId} AND "isPrivate" = false
          FOR SHARE`
      : [];
  if (segment.length === 0) throw segmentNotInDirectory(segmentId);
}

/**
 * ENG-7269: the refusal for `targeting.filters` on a survey targeted with a shared segment. That segment is
 * the targeting of every survey that uses it, so a survey update never writes it.
 */
export const sharedSegmentTargetingError = (): V3SurveyReferenceValidationError =>
  new V3SurveyReferenceValidationError([
    {
      name: "targeting.filters",
      reason:
        "This survey is targeted with a shared segment, which a survey update can't change. Edit the segment in the app instead.",
    },
  ]);

/**
 * ENG-7269: refuses changing the filters of a survey's own private segment while another segment nests it
 * (data from before nesting a private segment was refused): the change would reach every survey on the
 * nesting segment. Read through `client` so a caller's transaction sees its own writes.
 */
export async function assertV3OwnSegmentNotNestedElsewhere(
  segmentId: string,
  client: Prisma.TransactionClient = prisma
): Promise<void> {
  if (await isNestedByAnotherSegment(segmentId, client)) {
    throw new V3SurveyReferenceValidationError([
      { name: "targeting.filters", reason: PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE },
    ]);
  }
}

/**
 * ENG-7269: the survey's targeting changed between this request's read and its write (another save of the
 * same survey). The request was fine, so the v3 layer answers 409 and the caller re-reads and retries.
 */
export class V3SurveyTargetingChangedError extends Error {
  constructor() {
    super("The survey's targeting changed since it was read. Re-read the survey and retry.");
    this.name = "V3SurveyTargetingChangedError";
  }
}

/**
 * Persist app-survey contact targeting onto the survey's own private segment. Writes the segment row
 * directly — mirroring updateSurveyInternal — so empty filters ("show to everyone") are supported, which
 * the EE updateSegment service rejects. Entitlement is gated by the caller before invoking this.
 *
 * ENG-7269: the write's own `where` repeats that the segment is private and used by `ownerSurveyId` alone,
 * so a segment shared after the caller read the survey refuses the write instead of retargeting the
 * surveys that now use it.
 *
 * Pass a transaction client (`tx`) to write atomically alongside the survey update.
 */
export async function setV3SurveySegmentFilters(
  {
    segmentId,
    ownerSurveyId,
    workspaceId,
    filters,
    storedFilters,
  }: {
    segmentId: string;
    ownerSurveyId: string;
    workspaceId: string;
    filters: TV3SurveyFilters;
    /** The filters the request read and checked against; the write lands only while they are stored. */
    storedFilters: unknown;
  },
  client: Prisma.TransactionClient = prisma
): Promise<void> {
  try {
    await client.segment.update({
      where: {
        id: segmentId,
        workspaceId,
        isPrivate: true,
        // Still linked to the survey, and to no other: a survey moved to another segment since the read
        // doesn't write the one it left.
        surveys: { some: { id: ownerSurveyId }, every: { id: ownerSurveyId } },
        filters: { equals: storedFilters ?? [] },
      },
      data: { filters },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2025") {
        // Private and used by no other survey: its filters changed, or the survey moved to another segment,
        // since the read (409). Otherwise it was shared, or isn't this workspace's (422, as the pre-check says).
        const stillOwn = await client.segment.findFirst({
          where: { id: segmentId, workspaceId, isPrivate: true, surveys: { every: { id: ownerSurveyId } } },
          select: { id: true },
        });
        throw stillOwn ? new V3SurveyTargetingChangedError() : sharedSegmentTargetingError();
      }
      throw new DatabaseError(error.message);
    }
    throw error;
  }
}

/**
 * The `invalid_reference` params for targeting filters that nest a segment: one that is not this
 * workspace's, or (ENG-6870) one whose own filters read a survey the caller cannot see — a nested segment
 * reads the surveys it names, so they are held to the same visibility as a survey named directly. A survey
 * that no longer exists reads nothing. One existence/visibility lookup pair covers every reference.
 */
async function getV3SegmentReferenceIssues(
  segmentRefs: TV3TargetingFilterReference[],
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput,
  storedSegmentIds: ReadonlySet<string>
): Promise<InvalidParam[]> {
  const issues: InvalidParam[] = [];
  const issue = (reference: TV3TargetingFilterReference, reason: string): InvalidParam => ({
    name: reference.path,
    reason,
    code: "invalid_reference",
    identifier: reference.value,
  });

  // Scope to the segments the workspace reaches, its directory's (decision 24) — `getSegment(id)` is
  // global, so a bare existence check would accept (and store) a reference to another directory's segment.
  const segments = await getSegments(workspaceId, ALL_SEGMENT_SURVEY_REFS);
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]));
  for (const reference of segmentRefs) {
    const segment = segmentsById.get(reference.value);
    if (!segment) {
      issues.push(issue(reference, `Segment '${reference.value}' was not found in this workspace`));
    } else if (segment.isPrivate && !storedSegmentIds.has(segment.id)) {
      // ENG-7269: a private segment is one survey's own targeting; nesting it would let that survey's
      // save change this survey's audience. A reference the stored tree already holds stays, as in the app.
      issues.push(issue(reference, PRIVATE_SEGMENT_NESTED_MESSAGE));
    }
  }

  const referencedSegments = segments.filter((candidate) =>
    segmentRefs.some((ref) => ref.value === candidate.id)
  );
  const readSurveyIds = [...(await getSurveyIdsReadBySegments(referencedSegments, workspaceId))];
  if (readSurveyIds.length === 0) return issues;

  const [existing, visible] = await Promise.all([
    getExistingWorkspaceSurveyIds(workspaceId, readSurveyIds, {}),
    getExistingWorkspaceSurveyIds(workspaceId, readSurveyIds, visibleSurveyWhere),
  ]);
  const hidden = new Set(
    readSurveyIds.filter((surveyId) => existing.has(surveyId) && !visible.has(surveyId))
  );
  if (hidden.size === 0) return issues;

  // Only on refusal: walk each referenced segment on its own to name the ones that read a hidden survey.
  for (const segment of referencedSegments) {
    const read = await getSurveyIdsReadBySegments([segment], workspaceId); // NOSONAR
    if (![...read].some((surveyId) => hidden.has(surveyId))) continue;
    for (const reference of segmentRefs.filter((ref) => ref.value === segment.id)) {
      issues.push(
        issue(reference, `Segment '${reference.value}' filters on a survey you don't have access to`)
      );
    }
  }
  return issues;
}

/**
 * Validate that every app-survey targeting filter can resolve — contact-attribute keys (incl. the
 * "userId" person identifier) and referenced segments must exist in the workspace, unsupported person
 * identifiers are rejected, and device values must be a known device. Mirrors trigger action-class
 * validation (see resolveV3SurveyTriggers): each problem becomes a structured `invalid_reference` param
 * the v3 layer maps to a 422. Workspace lookups are skipped when no filter needs them.
 *
 * `tx`, when the write runs inside a caller's transaction (ENG-6845), is where the attribute keys are
 * read from: an import creates the keys its targeting names in that transaction, before this check.
 * `storedFilters` is the tree a PATCH replaces: a private segment it already names is not a new reference.
 */
export async function assertV3SurveyTargetingFilterReferences(
  workspaceId: string,
  filters: TV3SurveyFilters,
  visibleSurveyWhere: Prisma.SurveyWhereInput,
  tx?: Prisma.TransactionClient,
  storedFilters: unknown = []
): Promise<void> {
  const references = collectV3TargetingFilterReferences(filters, "targeting.filters");

  if (references.length === 0) {
    return;
  }

  const invalidParams: InvalidParam[] = [];

  // Static rejections that can never match — no workspace lookup needed.
  for (const reference of references.filter((ref) => ref.kind === "unsupportedPersonIdentifier")) {
    invalidParams.push({
      name: reference.path,
      reason: `Unsupported person identifier '${reference.value}'; only 'userId' is supported`,
      code: "invalid_reference",
      identifier: reference.value,
    });
  }
  for (const reference of references.filter((ref) => ref.kind === "invalidDeviceValue")) {
    invalidParams.push({
      name: reference.path,
      reason: `Unsupported device '${reference.value}'; expected one of: ${V3_TARGETING_DEVICE_VALUES.join(", ")}`,
      code: "invalid_reference",
      identifier: reference.value,
    });
  }

  const attributeKeyRefs = references.filter((ref) => ref.kind === "attributeKey");
  if (attributeKeyRefs.length > 0) {
    const attributeKeys = tx
      ? await tx.contactAttributeKey.findMany({
          where: whereAttributeKeysOfWorkspace(workspaceId),
          select: { key: true },
        })
      : await getContactAttributeKeys(workspaceId);
    const knownKeys = new Set(attributeKeys.map((attributeKey) => attributeKey.key));
    for (const reference of attributeKeyRefs.filter((ref) => !knownKeys.has(ref.value))) {
      invalidParams.push({
        name: reference.path,
        reason: `Contact attribute key '${reference.value}' was not found in this workspace`,
        code: "invalid_reference",
        identifier: reference.value,
      });
    }
  }

  const segmentRefs = references.filter((ref) => ref.kind === "segment");
  if (segmentRefs.length > 0) {
    const storedSegmentIds = new Set(
      collectV3TargetingFilterReferences(storedFilters as TV3SurveyFilters, "targeting.filters")
        .filter((ref) => ref.kind === "segment")
        .map((ref) => ref.value)
    );
    invalidParams.push(
      ...(await getV3SegmentReferenceIssues(segmentRefs, workspaceId, visibleSurveyWhere, storedSegmentIds))
    );
  }

  const surveyRefs = references.filter((ref) => ref.kind === "survey");
  if (surveyRefs.length > 0) {
    // Scope to the workspace's own surveys so a survey-interaction filter cannot reference another
    // workspace's survey. Look up by the exact referenced ids (not the picker's bounded recent list)
    // so a valid survey in a large workspace isn't wrongly rejected for being outside that window.
    // ENG-3282: and only surveys the caller may see. A restricted survey they cannot read answers
    // exactly like an unknown id, so the response never reveals that it exists.
    const knownSurveyIds = await getExistingWorkspaceSurveyIds(
      workspaceId,
      surveyRefs.map((ref) => ref.value),
      visibleSurveyWhere
    );
    for (const reference of surveyRefs.filter((ref) => !knownSurveyIds.has(ref.value))) {
      invalidParams.push({
        name: reference.path,
        reason: `Survey '${reference.value}' was not found in this workspace`,
        code: "invalid_reference",
        identifier: reference.value,
      });
    }
  }

  if (invalidParams.length > 0) {
    throw new V3SurveyReferenceValidationError(invalidParams);
  }
}
