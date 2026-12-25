import type { Prisma } from "@formbricks/database/prisma";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import type { ProblemBody } from "@/app/api/v3/lib/problem-response";
import type { TV3SegmentResource } from "@/app/api/v3/segments/serializers";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import type { TSegmentWithDirectory } from "@/modules/ee/contacts/segments/lib/segments";

/**
 * Fixtures shared by `segment-operation-shared.test.ts`, `segment-operations.read-create.test.ts` and
 * `segment-operations.patch-delete.test.ts`. Each test file declares its own `vi.mock` lines (they are
 * hoisted per file); nothing here touches a mock.
 */

export const directoryId = "cldir000000000000000000001";
export const organizationId = "clorg000000000000000000001";
export const segmentId = "clseg000000000000000000001";
export const workspaceId = "clws0000000000000000000001";
export const readableWorkspaceId = "clws0000000000000000000002";
export const surveyId = "clsv0000000000000000000001";

export const actor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: "u",
};
export const visibleSurveyWhere: Prisma.SurveyWhereInput = { status: "inProgress" };

export const access: TV3ContactDirectoryContents = {
  contactDirectoryId: directoryId,
  organizationId,
  matchingKey: "email",
  workspaceIds: [workspaceId],
};

/** One `attribute equals value` filter. */
export const attributeFilters = (id: string, contactAttributeKey: string, value: string): TBaseFilters => [
  {
    id,
    connector: null,
    resource: {
      id: `${id}-r`,
      root: { type: "attribute", contactAttributeKey },
      value,
      qualifier: { operator: "equals" },
    },
  },
];

export const filtersA = attributeFilters("f1", "plan", "pro");
export const filtersB = attributeFilters("f2", "role", "admin");

export const updatedAt = new Date("2026-05-01T10:00:00.000Z");

/** The segment as stored: every survey it targets. */
export const storedSegment: TSegmentWithDirectory = {
  id: segmentId,
  title: "VIPs",
  description: "Top customers",
  isPrivate: false,
  filters: filtersA,
  workspaceId,
  createdAt: updatedAt,
  updatedAt,
  surveys: [surveyId],
  activeSurveys: [{ id: surveyId, name: "Onboarding" }],
  inactiveSurveys: [],
  directoryId,
};

/** The segment as a reader sees it. */
export const segmentResource: TV3SegmentResource = {
  id: segmentId,
  title: "VIPs",
  description: "Top customers",
  isPrivate: false,
  filters: filtersA,
  surveys: [surveyId],
  activeSurveys: [{ id: surveyId, name: "Onboarding" }],
  inactiveSurveys: [],
  createdAt: updatedAt.toISOString(),
  updatedAt: updatedAt.toISOString(),
};

export const problem = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as ProblemBody,
});
