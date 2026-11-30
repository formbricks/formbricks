import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { resolvePostWorkspaceDeletionDestination } from "./delete-workspace";

const cookieStore = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => cookieStore }));

/**
 * Where the dashboard goes after a workspace is deleted, read from real rows. Deleting used to navigate
 * to "/", whose onboarding gate sends owners and managers into the new-workspace flow when the
 * organization's surviving workspace has no survey yet. Navigating straight to that workspace has to run
 * the same gate, or deleting a workspace would be the one way to skip onboarding.
 *
 * The selection and the gate are unit tested with mocks (`post-workspace-deletion-redirect.test.ts`,
 * `delete-workspace.test.ts`); this proves the survey count they read is the database's, after the
 * deletion has committed.
 */
const ids = { organization: "", deleted: "", surviving: "" };

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "Workspace delete org" } });
  const deleted = await prisma.workspace.create({
    data: { name: "Deleted", organizationId: organization.id },
    select: { id: true },
  });
  const surviving = await prisma.workspace.create({
    data: { name: "Surviving", organizationId: organization.id },
    select: { id: true },
  });
  // The deleted workspace's own survey: it must not count for the survivor once it is gone.
  await prisma.survey.create({
    data: { name: "Gone with its workspace", type: "link", status: "draft", workspaceId: deleted.id },
  });
  Object.assign(ids, { organization: organization.id, deleted: deleted.id, surviving: surviving.id });
};

const deleteAndResolve = async () => {
  await prisma.workspace.delete({ where: { id: ids.deleted } });
  return resolvePostWorkspaceDeletionDestination({ id: ids.deleted, organizationId: ids.organization });
};

describe("the destination after deleting a workspace", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetDb();
    await seed();
  });

  test("still runs the onboarding redirect when the surviving workspace has no survey", async () => {
    const destination = await deleteAndResolve();

    // The onboarding flow wins over the surviving workspace itself ("/survey" self-hosted, "/plan" on Cloud).
    expect(destination.workspaceId).toBe(ids.surviving);
    expect(destination.path).toMatch(
      new RegExp(`^/organizations/${ids.organization}/workspaces/new/(survey|plan)$`)
    );
    // The cookie names the surviving workspace, not the one just deleted, so account settings stay in
    // this organization even though the onboarding path refreshes no workspace cookie.
    expect(cookieStore.set).toHaveBeenCalledWith(
      "formbricks-workspace-id",
      ids.surviving,
      expect.objectContaining({ path: "/" })
    );
  });

  test("opens the surviving workspace once it has a survey", async () => {
    await prisma.survey.create({
      data: { name: "Survivor's survey", type: "link", status: "draft", workspaceId: ids.surviving },
    });

    await expect(deleteAndResolve()).resolves.toEqual({
      workspaceId: ids.surviving,
      path: `/workspaces/${ids.surviving}/`,
    });
  });
});
