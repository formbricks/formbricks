import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteWorkspaceOperation } from "@/app/api/internal/workspaces/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";
import { FORMBRICKS_WORKSPACE_ID_COOKIE } from "@/lib/localStorage";

const cookieStore = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(cookieStore) }));

/**
 * Where the dashboard goes after a workspace is deleted, through the operation the settings page's Delete
 * button calls, against real PostgreSQL and SpiceDB. Deleting used to navigate to "/", whose onboarding
 * gate sends owners and managers into the new-workspace flow when the organization's surviving workspace
 * has no survey yet. Navigating straight to that workspace has to run the same gate, or deleting a
 * workspace would be the one way to skip onboarding.
 *
 * The selection and the gate are unit tested with mocks (`post-workspace-deletion-redirect.test.ts`,
 * `delete-workspace.test.ts`); this proves the deletion and the survey count the gate reads are the
 * database's.
 */
const ids = { organization: "", owner: "", deleted: "", surviving: "" };
const DELETED_NAME = "Deleted";

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "Workspace delete org" } });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "owner@workspace-delete.test" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  const deleted = await prisma.workspace.create({
    data: { name: DELETED_NAME, organizationId: organization.id },
    select: { id: true },
  });
  const surviving = await prisma.workspace.create({
    data: { name: "Surviving", organizationId: organization.id },
    select: { id: true },
  });
  Object.assign(ids, {
    organization: organization.id,
    owner: owner.id,
    deleted: deleted.id,
    surviving: surviving.id,
  });
  await synchronizeAuthzedIntegrationFixture();
};

/** The owner confirms the deletion by typing the workspace's name, as the dialog asks. */
const deleteAsOwner = async (): Promise<{ workspaceId: string | null; path: string }> => {
  const response = await deleteWorkspaceOperation({
    authentication: sessionOf(ids.owner),
    workspaceId: ids.deleted,
    body: { confirmationName: DELETED_NAME },
    requestId: "req",
    instance: `/api/internal/workspaces/${ids.deleted}/deletions`,
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: { destination: { workspaceId: string | null; path: string } } })
    .data.destination;
};

describe("the destination after deleting a workspace", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetDb();
    await seed();
  }, 120_000);

  test("still runs the onboarding redirect when the surviving workspace has no survey", async () => {
    const destination = await deleteAsOwner();

    expect(await prisma.workspace.findUnique({ where: { id: ids.deleted } })).toBeNull();
    // The onboarding flow wins over the surviving workspace itself ("/survey" self-hosted, "/plan" on Cloud).
    expect(destination.workspaceId).toBe(ids.surviving);
    expect(destination.path).toMatch(
      new RegExp(`^/organizations/${ids.organization}/workspaces/new/(survey|plan)$`)
    );
    // The cookie names the surviving workspace, not the one just deleted, so account settings stay in
    // this organization even though the onboarding path refreshes no workspace cookie.
    expect(cookieStore.set).toHaveBeenCalledWith(
      FORMBRICKS_WORKSPACE_ID_COOKIE,
      ids.surviving,
      expect.objectContaining({ path: "/" })
    );
  });

  test("opens the surviving workspace once it has a survey", async () => {
    await prisma.survey.create({
      data: { name: "Survivor's survey", type: "link", status: "draft", workspaceId: ids.surviving },
    });

    await expect(deleteAsOwner()).resolves.toEqual({
      workspaceId: ids.surviving,
      path: `/workspaces/${ids.surviving}/`,
    });
  });
});
