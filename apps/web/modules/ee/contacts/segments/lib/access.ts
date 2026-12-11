import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TSegment } from "@formbricks/types/segment";
import { getOrganization } from "@/lib/organization/service";
import { type TSurveyActorContext, resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  assertSegmentSurveyFiltersVisible,
  isPrivateSegmentOfHiddenSurvey,
} from "@/modules/ee/contacts/segments/lib/helper";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";

export const ADVANCED_TARGETING_NOT_ALLOWED_MESSAGE =
  "Advanced targeting is not allowed for this organization";

/**
 * The licence gate every segment read and write shares: the organization must exist and have Contacts.
 * Throws `ResourceNotFoundError` for an unknown organization, `OperationNotAllowedError` without Contacts.
 */
export const checkAdvancedTargetingPermission = async (organizationId: string): Promise<void> => {
  const organization = await getOrganization(organizationId);
  if (!organization) {
    throw new ResourceNotFoundError("Organization", organizationId);
  }

  if (!(await getIsContactsEnabled(organizationId))) {
    throw new OperationNotAllowedError(ADVANCED_TARGETING_NOT_ALLOWED_MESSAGE);
  }
};

/**
 * ENG-6870: attaching or copying a segment onto a survey targets that survey at whoever the segment's
 * survey-interaction filters match, and the survey's responses then show who they are. So the caller must
 * see every survey those filters read, as if they had written them. `workspaceId` is the survey's: a shared
 * segment may have been made in another workspace of the directory (decision 24), so its own `workspaceId`
 * is not the one to check against. ENG-7556: a private segment is its survey's targeting, so it is not found
 * for a caller who can't see that survey. Throws `InvalidInputError` when a filter reads a survey they can't
 * see, and `ResourceNotFoundError` for a segment private to a hidden survey.
 */
export const assertCanTargetWithSegment = async (
  userId: string,
  organizationId: string,
  segment: Pick<TSegment, "id" | "filters" | "isPrivate" | "surveys">,
  workspaceId: string
): Promise<void> =>
  assertActorCanTargetWithSegment(
    await resolveSurveyActorContext({ type: "user", id: userId }, organizationId),
    segment,
    workspaceId
  );

/**
 * {@link assertCanTargetWithSegment} for a caller whose visibility context is already resolved: a user or
 * an API key (the v3 survey PATCH, ENG-7746). The one rule both entry points apply.
 */
export const assertActorCanTargetWithSegment = async (
  actor: TSurveyActorContext,
  segment: Pick<TSegment, "id" | "filters" | "isPrivate" | "surveys">,
  workspaceId: string,
  /** The caller's transaction, when the check runs inside one: its reads go through it. */
  client?: Prisma.TransactionClient
): Promise<void> => {
  if (await isPrivateSegmentOfHiddenSurvey(segment, actor, client)) {
    throw new ResourceNotFoundError("segment", segment.id);
  }
  await assertSegmentSurveyFiltersVisible(segment.filters, workspaceId, actor, segment.id, client);
};
