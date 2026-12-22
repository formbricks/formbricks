import {
  READS,
  READ_ALL,
  type TSetup,
  expectNotFound,
  listedWorkspaceIds,
  problemOf,
  seedWorkspace,
  setAccess,
  setUp,
  sorted,
} from "./__mocks__/mcp-workspace-access-integration-setup";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";

describe("organization & workspace access on MCP calls", () => {
  let setup: TSetup;
  beforeEach(async () => {
    setup = await setUp();
  }, 120_000);

  test("Only selected workspaces: in-grant resources are reached, every other one is not found", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });

    for (const [tool, args] of READS) {
      const inGrant = await callMcpTool({ accessToken: setup.accessToken }, tool, args(setup.inside));
      expect(succeeded(inGrant), `${tool}: ${toolText(inGrant)}`).toBe(true);
      expectNotFound(await callMcpTool({ accessToken: setup.accessToken }, tool, args(setup.outside)));
      expectNotFound(await callMcpTool({ accessToken: setup.accessToken }, tool, args(setup.elsewhere)));
    }
    expect(await listedWorkspaceIds(setup)).toEqual([setup.inside.workspaceId]);
  }, 120_000);

  // A contact directory's contents follow its linked workspaces (ADR 0096): a grant reaches them through
  // any linked workspace it selects, and a directory only out-of-grant workspaces use is not found.
  test("Only selected workspaces: a contact directory is reached through a linked workspace in the grant", async () => {
    await setAccess(
      setup,
      { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
      { contactAttributes: "read" }
    );
    const directoryOf = async (organizationId: string, name: string, workspaceIds: string[]) => {
      const directory = await prisma.contactDirectory.create({
        data: { organizationId, name, matchingKey: "email" },
        select: { id: true },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: workspaceIds } },
        data: { contactDirectoryId: directory.id },
      });
      return directory.id;
    };
    const shared = await directoryOf(setup.acmeId, "Shared", [
      setup.inside.workspaceId,
      setup.outside.workspaceId,
    ]);
    const outsideOnly = await directoryOf(setup.globexId, "Elsewhere", [setup.elsewhere.workspaceId]);
    const unlinked = await directoryOf(setup.acmeId, "Unlinked", []);
    const keysOf = (contactDirectoryId: string) =>
      callMcpTool({ accessToken: setup.accessToken }, "list_contact_attribute_keys", { contactDirectoryId });

    const reached = await keysOf(shared);
    expect(succeeded(reached), toolText(reached)).toBe(true);
    expectNotFound(await keysOf(outsideOnly));
    expectNotFound(await keysOf(unlinked));
  }, 120_000);

  // ENG-7746: linking into a directory with workspaces needs contents write through one of them, which a
  // whole-organization grant reaches as the Owner's own access does.
  test("Only selected organizations: an Owner's grant links a workspace to a directory with contacts", async () => {
    await setAccess(
      setup,
      { access: "organizations", organizationIds: [setup.acmeId] },
      { contactDirectories: "write" }
    );
    const directory = await prisma.contactDirectory.create({
      data: { organizationId: setup.acmeId, name: "With contacts", matchingKey: "email" },
      select: { id: true },
    });
    await prisma.workspace.update({
      where: { id: setup.inside.workspaceId },
      data: { contactDirectoryId: directory.id },
    });
    await prisma.contact.create({
      data: { workspaceId: setup.inside.workspaceId, directoryId: directory.id },
    });

    const linked = await callMcpTool(
      { accessToken: setup.accessToken },
      "link_workspace_to_contact_directory",
      {
        contactDirectoryId: directory.id,
        workspaceId: setup.outside.workspaceId,
      }
    );

    expect(succeeded(linked), toolText(linked)).toBe(true);
    expect(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: setup.outside.workspaceId } }))
        .contactDirectoryId
    ).toBe(directory.id);
  }, 120_000);

  // ENG-7746: a directory with no workspaces that still holds contents gives write on all of them to the
  // workspace linked into it, so only access covering the whole organization may link one: for a grant,
  // one selecting the whole organization whose user is an Owner or Manager. Only those roles hold Contact
  // directories write at all, and only whole-organization grants may carry it (`MCP_WHOLE_ORGANIZATION_
  // PERMISSIONS`), so the check that matters here is SpiceDB's `organization.manage` under the grant's reach.
  describe("linking into a directory with no workspaces", () => {
    /** A directory of acme with no workspaces that keeps a contact, as an unlink leaves it. */
    const workspacelessDirectoryWithContact = async () => {
      const directory = await prisma.contactDirectory.create({
        data: { organizationId: setup.acmeId, name: `No workspaces ${Date.now()}`, matchingKey: "email" },
        select: { id: true },
      });
      await prisma.contact.create({
        data: { workspaceId: setup.outside.workspaceId, directoryId: directory.id },
      });
      return directory.id;
    };
    const linkInside = (contactDirectoryId: string) =>
      callMcpTool({ accessToken: setup.accessToken }, "link_workspace_to_contact_directory", {
        contactDirectoryId,
        workspaceId: setup.inside.workspaceId,
      });
    const directoryOfInside = async () =>
      (await prisma.workspace.findUniqueOrThrow({ where: { id: setup.inside.workspaceId } }))
        .contactDirectoryId;

    let insideDirectory: string | null = null;
    beforeEach(async () => {
      // `inside` leaves its directory for the test and goes back to it after, as other tests expect it.
      insideDirectory = await directoryOfInside();
      await prisma.workspace.update({
        where: { id: setup.inside.workspaceId },
        data: { contactDirectoryId: null },
      });
    });
    afterEach(async () => {
      await prisma.workspace.update({
        where: { id: setup.inside.workspaceId },
        data: { contactDirectoryId: insideDirectory },
      });
    });

    test("an Owner's grant selecting one workspace can't link into one that holds contacts", async () => {
      // The grant can't carry Contact directories write, so the tool refuses before the operation (and its
      // link gate) runs: the hole is closed one layer earlier for grants. The test below shows a grant
      // covering the organization passes the gate; the gate's refusals are in directory-link-access.test.ts
      // and workspace-links.populated-directory.integration.test.ts.
      await setAccess(
        setup,
        { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
        { contactDirectories: "write" }
      );
      const populated = await workspacelessDirectoryWithContact();

      const refused = await linkInside(populated);

      expect(refused.result?.isError, toolText(refused)).toBe(true);
      expect(problemOf(refused)).toMatchObject({ status: 403, code: "forbidden" });
      expect(await directoryOfInside()).toBeNull();
    }, 120_000);

    test("an Owner's grant selecting the whole organization links into one that holds contacts", async () => {
      await setAccess(
        setup,
        { access: "organizations", organizationIds: [setup.acmeId] },
        { contactDirectories: "write" }
      );
      const populated = await workspacelessDirectoryWithContact();

      const linked = await linkInside(populated);

      expect(succeeded(linked), toolText(linked)).toBe(true);
      expect(await directoryOfInside()).toBe(populated);
    }, 120_000);
  });

  test("an id outside the grant answers exactly as a made-up one", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });

    const outOfGrant = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    const madeUp = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: "z6p0x2v7q0m7r4c9k1n3b5h8",
    });
    expect(problemOf(outOfGrant)).toEqual({
      ...problemOf(madeUp),
      requestId: problemOf(outOfGrant).requestId,
    });
  });

  test("archive and restore answer an out-of-grant id like a made-up one, and change nothing", async () => {
    await setAccess(
      setup,
      { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
      { ...READ_ALL, surveys: "write" }
    );

    const outOfGrant = await callMcpTool({ accessToken: setup.accessToken }, "archive_survey", {
      surveyId: setup.outside.surveyId,
      confirm: true,
    });
    const madeUp = await callMcpTool({ accessToken: setup.accessToken }, "archive_survey", {
      surveyId: "z6p0x2v7q0m7r4c9k1n3b5h8",
      confirm: true,
    });
    expect(problemOf(outOfGrant)).toEqual({
      ...problemOf(madeUp),
      requestId: problemOf(outOfGrant).requestId,
    });
    expect(await prisma.survey.findUnique({ where: { id: setup.outside.surveyId } })).toMatchObject({
      archivedAt: null,
    });

    await prisma.survey.update({
      where: { id: setup.outside.surveyId },
      data: { archivedAt: new Date() },
    });
    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "restore_survey", {
        surveyId: setup.outside.surveyId,
      })
    );
    expect(
      (await prisma.survey.findUnique({ where: { id: setup.outside.surveyId } }))?.archivedAt
    ).toBeInstanceOf(Date);
  });

  test("Only selected organizations reaches every workspace in them, a later one included", async () => {
    await setAccess(setup, { access: "organizations", organizationIds: [setup.acmeId] });
    const later = await seedWorkspace(setup.acmeId, "Later", setup.userId);
    await synchronizeAuthzedIntegrationFixture();

    for (const [tool, args] of READS) {
      for (const resources of [setup.inside, setup.outside, later]) {
        const outcome = await callMcpTool({ accessToken: setup.accessToken }, tool, args(resources));
        expect(succeeded(outcome), `${tool}: ${toolText(outcome)}`).toBe(true);
      }
      expectNotFound(await callMcpTool({ accessToken: setup.accessToken }, tool, args(setup.elsewhere)));
    }
    expect(await listedWorkspaceIds(setup)).toEqual(
      sorted(setup.inside.workspaceId, setup.outside.workspaceId, later.workspaceId)
    );
  }, 120_000);

  test("Only selected workspaces leaves a later workspace out", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const later = await seedWorkspace(setup.acmeId, "Later", setup.userId);
    await synchronizeAuthzedIntegrationFixture();

    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", { surveyId: later.surveyId })
    );
    expect(await listedWorkspaceIds(setup)).toEqual([setup.inside.workspaceId]);
  });

  test("All access reaches every organization the user belongs to, one joined later included", async () => {
    await setAccess(setup, { access: "all" });
    const joined = await prisma.organization.create({ data: { name: "Joined" } });
    await prisma.membership.create({
      data: { userId: setup.userId, organizationId: joined.id, role: "owner", accepted: true },
    });
    const later = await seedWorkspace(joined.id, "Joined", setup.userId);
    await synchronizeAuthzedIntegrationFixture();

    for (const resources of [setup.inside, setup.elsewhere, later]) {
      const outcome = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: resources.surveyId,
      });
      expect(succeeded(outcome), toolText(outcome)).toBe(true);
    }
    expect(await listedWorkspaceIds(setup)).toEqual(
      sorted(
        setup.inside.workspaceId,
        setup.outside.workspaceId,
        setup.elsewhere.workspaceId,
        later.workspaceId
      )
    );
  });
});
