import { createId } from "@paralleldrive/cuid2";
import { beforeEach } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilter, TBaseFilters, TSegmentFilter } from "@formbricks/types/segment";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * ENG-7269 against real Postgres: a segment write must answer for every survey the segment is connected
 * to, not only the ids the request names; and deleting a segment another segment's filter reads must be
 * refused instead of leaving a dangling reference. The unit suites mock Prisma, so only a real database
 * shows that the conditional UPDATE's relation filter matches the rows it claims to, and that the
 * visibility-scoped lookup admits exactly the surveys `survey.write` would.
 *
 * Fixture: `visible` is a workspace-visible app survey, `restricted` a restricted one owned by someone
 * else, `memberPrivate` a restricted one owned by the member. `target` is the shared segment under test.
 */

/** A filter whose resource is a single condition, not a nested group: its `resource` spreads as an object. */
type TLeafFilter = Omit<TBaseFilter, "resource"> & { resource: TSegmentFilter };

export const attributeFilters = (value: string): TLeafFilter[] => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value,
    },
  },
];

export const nestedSegmentFilters = (segmentId: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "segment", segmentId },
      qualifier: { operator: "userIsIn" },
      value: "",
    },
  },
];

export let workspaceId: string;
export let organizationId: string;
export let directoryId: string;
export let ownerId: string;
export let memberId: string;
export const ids = {
  visible: "",
  restricted: "",
  memberPrivate: "",
  target: "",
  referenced: "",
  control: "",
};

export const createSurvey = async (
  name: string,
  visibility: "restricted" | "workspace",
  owner: string
): Promise<string> =>
  (
    await prisma.survey.create({
      data: { name, type: "app", status: "inProgress", visibility, ownerId: owner, workspaceId },
      select: { id: true },
    })
  ).id;

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-7269 Org" } });
  organizationId = organization.id;
  // On a contact directory, as every workspace that uses segments is: its segments get the directory's id.
  ({ workspaceId, directoryId } = await createWorkspaceWithContactDirectory(
    organizationId,
    "ENG-7269 Workspace"
  ));
  ownerId = (await prisma.user.create({ data: { name: "Owner", email: "owner@eng7269.test" } })).id;
  memberId = (await prisma.user.create({ data: { name: "Member", email: "member@eng7269.test" } })).id;

  ids.visible = await createSurvey("Visible", "workspace", ownerId);
  ids.restricted = await createSurvey("Restricted", "restricted", ownerId);
  ids.memberPrivate = await createSurvey("Member's own", "restricted", memberId);

  ids.target = (
    await prisma.segment.create({
      data: {
        title: "Target",
        isPrivate: false,
        filters: attributeFilters("old@example.com"),
        workspaceId,
        surveys: { connect: { id: ids.visible } },
      },
      select: { id: true },
    })
  ).id;

  ids.referenced = (
    await prisma.segment.create({
      data: { title: "Referenced", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;

  ids.control = (
    await prisma.segment.create({
      data: { title: "Control", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;
});
