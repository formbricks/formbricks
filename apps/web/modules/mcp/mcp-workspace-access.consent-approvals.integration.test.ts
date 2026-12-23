import {
  EVERYTHING,
  READ_ALL,
  type TSetup,
  expectNotFound,
  problemOf,
  setAccess,
  setUp,
  sorted,
  spicedbLookups,
  spicedbWrites,
  viewerChecks,
} from "./__mocks__/mcp-workspace-access-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { authorize, consent, grant, refresh, registerClient } from "@/integration/oauth-flow";
import {
  getIsContactsEnabled,
  getIsFeedbackDirectoriesEnabled,
  getIsWorkflowsEnabled,
} from "@/modules/ee/license-check/lib/utils";
import type { TMcpGrantPermissions } from "./grant";
import { getMcpGrant } from "./grant-store";

describe("organization & workspace access on MCP calls", () => {
  let setup: TSetup;
  beforeEach(async () => {
    setup = await setUp();
  }, 120_000);

  // A failed Allow changes nothing, the consent the provider wrote before the grant hook ran included.
  // Each approval asks for fewer scopes than the consent it replaces, so a consent left as the provider
  // wrote it shows: a new client would skip the consent screen with no grant, and a re-approval would
  // leave a narrowed consent that the refresh check holds the earlier tokens to.
  describe("a failed approval leaves the consent as it was", () => {
    const NARROW = "offline_access surveys:read";
    const consentsOf = (fixture: TSetup, clientId: string) =>
      prisma.oauthConsent.findMany({ where: { userId: fixture.userId, clientId }, select: { scopes: true } });
    const sortedScopes = (scopes: string) => scopes.split(" ").sort((a, b) => a.localeCompare(b));
    const withSpiceDb = async <T>(down: { failing: boolean } | null, run: () => Promise<T>): Promise<T> => {
      if (down) down.failing = true;
      try {
        return await run();
      } finally {
        if (down) down.failing = false;
      }
    };

    test.each([
      ["422, a workspace the user can't select", 422, null],
      ["500, SpiceDB down while it checks the selection", 500, spicedbLookups],
    ] as const)("for a new client: %s", async (_case, status, down) => {
      const foreign = await prisma.workspace.create({
        data: {
          name: "Not mine",
          organizationId: (await prisma.organization.create({ data: { name: "Stranger" } })).id,
        },
      });
      await synchronizeAuthzedIntegrationFixture();
      const clientId = await registerClient("new client");
      const { target } = await authorize(setup.cookie, clientId, EVERYTHING);
      expect(target.pathname).toBe("/account/authorize");

      const response = await withSpiceDb(down, () =>
        consent(setup.cookie, target, {
          accept: true,
          scope: NARROW,
          mcp_grant: {
            permissions: { surveys: "read" },
            access: "workspaces",
            workspaceIds: [status === 422 ? foreign.id : setup.inside.workspaceId],
          },
        })
      );

      expect(response.status).toBe(status);
      expect(await consentsOf(setup, clientId)).toEqual([]);
      expect(await getMcpGrant(setup.userId, clientId)).toBeNull();
      // The next authorization asks again rather than issuing a code on a consent without a grant.
      expect((await authorize(setup.cookie, clientId, NARROW)).target.pathname).toBe("/account/authorize");
    });

    test.each([
      ["422, a workspace the user can't select", 422, null],
      ["500, SpiceDB down while it drops the narrowed reach", 500, spicedbWrites],
    ] as const)("for a re-approval with fewer scopes: %s", async (_case, status, down) => {
      await setAccess(setup, {
        access: "workspaces",
        workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
      });
      // Tokens of the wide consent, which a narrowed one would end at their next refresh.
      const wide = await grant(setup.cookie, setup.clientId, EVERYTHING);
      const stranger = await prisma.organization.create({ data: { name: "Stranger" } });
      const foreign = await prisma.workspace.create({
        data: { name: "Not mine", organizationId: stranger.id },
      });
      await synchronizeAuthzedIntegrationFixture();
      const { target } = await authorize(setup.cookie, setup.clientId, EVERYTHING, { prompt: "consent" });

      const response = await withSpiceDb(down, () =>
        consent(setup.cookie, target, {
          accept: true,
          scope: NARROW,
          mcp_grant: {
            permissions: { surveys: "read" },
            access: "workspaces",
            workspaceIds: status === 422 ? [foreign.id] : [setup.inside.workspaceId],
          },
        })
      );

      expect(response.status).toBe(status);
      const consents = await consentsOf(setup, setup.clientId);
      expect(consents).toHaveLength(1);
      expect([...consents[0].scopes].sort((a, b) => a.localeCompare(b))).toEqual(sortedScopes(EVERYTHING));
      expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
        permissions: READ_ALL,
        workspaceIds: sorted(setup.inside.workspaceId, setup.outside.workspaceId),
      });
      // The wide tokens keep working: nothing narrowed the consent they were issued under.
      expect((await refresh(setup.clientId, wide.refresh_token)).status).toBe(200);
    });

    // Two tabs approve the same new client. Tab B's Allow lands while tab A's is checking its selection,
    // then tab A's fails: putting back the consent tab A found must leave the consent tab B wrote.
    test("a failed approval leaves another tab's approval of the same client as it was", async () => {
      const clientId = await registerClient("two tabs");
      const tabA = await authorize(setup.cookie, clientId, EVERYTHING);
      const tabB = await authorize(setup.cookie, clientId, EVERYTHING);
      expect(tabA.target.pathname).toBe("/account/authorize");
      expect(tabB.target.pathname).toBe("/account/authorize");
      let approvedB: Response | undefined;
      spicedbLookups.beforeNext = async () => {
        approvedB = await consent(setup.cookie, tabB.target, {
          accept: true,
          mcp_grant: { permissions: READ_ALL, access: "all" },
        });
        spicedbLookups.failing = true;
      };

      let failedA: Response;
      try {
        failedA = await consent(setup.cookie, tabA.target, {
          accept: true,
          scope: NARROW,
          mcp_grant: {
            permissions: { surveys: "read" },
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId],
          },
        });
      } finally {
        spicedbLookups.failing = false;
        spicedbLookups.beforeNext = null;
      }

      expect(approvedB?.status).toBe(200);
      expect(failedA.status).toBe(500);
      const consents = await consentsOf(setup, clientId);
      expect(consents).toHaveLength(1);
      expect([...consents[0].scopes].sort((a, b) => a.localeCompare(b))).toEqual(sortedScopes(EVERYTHING));
      expect(await getMcpGrant(setup.userId, clientId)).toMatchObject({
        permissions: READ_ALL,
        access: "all",
      });
      // Tab B's consent still skips the consent screen.
      expect(
        (await authorize(setup.cookie, clientId, EVERYTHING)).target.searchParams.get("code")
      ).toBeTruthy();
    });

    // N4: the same two tabs, approving the same scopes, with tab B's write a second after tab A's. Tab B
    // updates the row tab A created; putting back what tab A found (no row) must not delete tab B's consent.
    test("a failed approval leaves a later approval of the same scopes, which rewrote its row, as it was", async () => {
      const clientId = await registerClient("two tabs, same scopes");
      const tabA = await authorize(setup.cookie, clientId, NARROW);
      const tabB = await authorize(setup.cookie, clientId, NARROW);
      let approvedB: Response | undefined;
      spicedbLookups.beforeNext = async () => {
        // Into the second after the one tab A's consent was stamped in (the provider stamps whole seconds),
        // so tab B's write can't be taken for tab A's.
        const { updatedAt } = await prisma.oauthConsent.findFirstOrThrow({
          where: { userId: setup.userId, clientId },
          select: { updatedAt: true },
        });
        const nextSecond = updatedAt.getTime() + 1_000;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextSecond - Date.now())));
        approvedB = await consent(setup.cookie, tabB.target, {
          accept: true,
          mcp_grant: { permissions: { surveys: "read" }, access: "all" },
        });
        spicedbLookups.failing = true;
      };

      let failedA: Response;
      try {
        failedA = await consent(setup.cookie, tabA.target, {
          accept: true,
          mcp_grant: {
            permissions: { surveys: "read" },
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId],
          },
        });
      } finally {
        spicedbLookups.failing = false;
        spicedbLookups.beforeNext = null;
      }

      expect(approvedB?.status).toBe(200);
      expect(failedA.status).toBe(500);
      const consents = await consentsOf(setup, clientId);
      expect(consents).toHaveLength(1);
      expect([...consents[0].scopes].sort((a, b) => a.localeCompare(b))).toEqual(sortedScopes(NARROW));
      expect(await getMcpGrant(setup.userId, clientId)).toMatchObject({ access: "all" });
      expect((await authorize(setup.cookie, clientId, NARROW)).target.searchParams.get("code")).toBeTruthy();
    });

    // N4 (round 5): tab A reads the consent (the snapshot), tab B's re-approval then saves new scopes,
    // and tab A writes over them and fails. Putting back what tab A replaced must give tab B's scopes,
    // not what tab A read before tab B wrote.
    test("a failed re-approval puts back the consent it overwrote, not the one it read earlier", async () => {
      await grant(setup.cookie, setup.clientId, EVERYTHING);
      const tabA = await authorize(setup.cookie, setup.clientId, EVERYTHING, { prompt: "consent" });
      const tabB = await authorize(setup.cookie, setup.clientId, EVERYTHING, { prompt: "consent" });
      let approvedB: Response | undefined;
      viewerChecks.beforeNext = async () => {
        approvedB = await consent(setup.cookie, tabB.target, {
          accept: true,
          scope: NARROW,
          mcp_grant: { permissions: { surveys: "read" }, access: "all" },
        });
        spicedbLookups.failing = true;
      };

      let failedA: Response;
      try {
        failedA = await consent(setup.cookie, tabA.target, {
          accept: true,
          scope: "offline_access responses:read",
          mcp_grant: {
            permissions: { responses: "read" },
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId],
          },
        });
      } finally {
        spicedbLookups.failing = false;
        viewerChecks.beforeNext = null;
      }

      expect(approvedB?.status).toBe(200);
      expect(failedA.status).toBe(500);
      const consents = await consentsOf(setup, setup.clientId);
      expect(consents).toHaveLength(1);
      expect([...consents[0].scopes].sort((a, b) => a.localeCompare(b))).toEqual(sortedScopes(NARROW));
    });
  });

  test("an edit widening the access applies on the next call with the same token", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: setup.outside.surveyId,
      })
    );

    await setAccess(setup, { access: "organizations", organizationIds: [setup.acmeId] });

    const after = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(after), toolText(after)).toBe(true);
  });

  // A plan refusal comes after authorization, so it reveals nothing outside the grant: it stays the 403
  // it is rather than turning into not found, which would tell the agent the resource is gone.
  test.each([
    {
      feature: "Workflows",
      unentitle: () => vi.mocked(getIsWorkflowsEnabled).mockResolvedValue(false),
      tool: "list_workflows",
      detail: "Workflows are not enabled for this organization",
      permissions: READ_ALL,
    },
    {
      feature: "Contacts",
      unentitle: () => vi.mocked(getIsContactsEnabled).mockResolvedValue(false),
      tool: "list_contact_attribute_keys",
      detail: "The contacts feature is not enabled for this organization.",
      permissions: { contactAttributes: "read" },
      // A contact directory's contents are addressed by the directory (ADR 0096): link one to the
      // in-grant workspace, which is what reaches it.
      args: async (fixture: TSetup) => {
        const directory = await prisma.contactDirectory.create({
          data: { organizationId: fixture.acmeId, name: "In", matchingKey: "email" },
          select: { id: true },
        });
        await prisma.workspace.update({
          where: { id: fixture.inside.workspaceId },
          data: { contactDirectoryId: directory.id },
        });
        return { contactDirectoryId: directory.id };
      },
    },
    {
      feature: "Unify Feedback",
      unentitle: () => vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(false),
      tool: "list_feedback_datasets",
      detail:
        "Unify Feedback is not enabled for this organization. It requires an Enterprise plan or license — an organization owner can enable it from the organization's billing or license settings.",
      permissions: READ_ALL,
    },
  ] satisfies {
    feature: string;
    unentitle: () => unknown;
    tool: string;
    detail: string;
    permissions: TMcpGrantPermissions;
    args?: (setup: TSetup) => Promise<Record<string, unknown>>;
  }[])(
    "without $feature, the plan refusal passes through a narrowed grant",
    async ({ unentitle, tool, detail, permissions, args }) => {
      await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] }, permissions);
      const toolArgs = args ? await args(setup) : { workspaceId: setup.inside.workspaceId };
      unentitle();
      try {
        const outcome = await callMcpTool({ accessToken: setup.accessToken }, tool, toolArgs);
        expect(outcome.result?.isError, toolText(outcome)).toBe(true);
        // The same 403 the REST API answers, not the not found an id outside the grant gets.
        expect(problemOf(outcome)).toMatchObject({ status: 403, code: "forbidden" });
        expect(JSON.parse(toolText(outcome)).error.detail).toBe(detail);
      } finally {
        vi.mocked(getIsWorkflowsEnabled).mockResolvedValue(true);
        vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
        vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(true);
      }
    }
  );
});
