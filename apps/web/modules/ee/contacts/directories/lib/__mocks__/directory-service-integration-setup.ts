import { createId } from "@paralleldrive/cuid2";
import { beforeEach } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import { resetDb } from "@/integration/reset-db";
import { createContactDirectory } from "../directory-service";

/**
 * ENG-7498: a workspace with no contact directory, and what changes when it gets one. Real Postgres,
 * because the behaviour lives in the rolling-deploy trigger (it leaves `directoryId` empty for such a
 * workspace) and in the unique keys a key merge has to respect.
 */

beforeEach(async () => {
  await resetDb();
});

export const createOrganization = async () =>
  (await prisma.organization.create({ data: { name: "ENG-7498 org" }, select: { id: true } })).id;

/** A workspace as `createWorkspace` makes it now: no directory, no keys (decisions 3 and 25). */
export const createWorkspaceWithoutDirectory = async (organizationId: string, name = "No directory") =>
  (await prisma.workspace.create({ data: { name, organizationId }, select: { id: true } })).id;

/** A stored segment filter list with one attribute filter on `key`. */
export const filterOn = (contactAttributeKey: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey },
      value: "x",
      qualifier: { operator: "equals" },
    },
  },
];

/** A directory with the given workspaces, made through the service as Settings makes it. */
export const createDirectoryWith = async (organizationId: string, name: string, workspaceNames: string[]) => {
  const workspaceIds: string[] = [];
  for (const workspaceName of workspaceNames) {
    workspaceIds.push(await createWorkspaceWithoutDirectory(organizationId, workspaceName));
  }
  const { id: directoryId } = await createContactDirectory({
    organizationId,
    name,
    matchingKey: "email",
    workspaceIds,
  });
  return { directoryId, workspaceIds };
};

export const directoryOf = async (workspaceId: string) =>
  (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).contactDirectoryId;

export const isArchived = async (directoryId: string) =>
  (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directoryId } })).isArchived;
