import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryTargetedSurveys } from "@formbricks/api-v3-schemas";
import {
  NONE,
  READ,
  apiKeyAuth,
  context,
  createDirectory,
  createTargetedSurvey,
  createWorkspace,
  makeKey,
  owner,
  restrict,
  seed,
  targetedSurveysOf,
  unlink,
  workspaceIdsOf,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/workspace-links";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { getV3ContactDirectory } from "./operations";

/**
 * The surveys that target a directory, as v3 lists them (ENG-7746, ADR 0063, ADR 0096).
 *
 * Against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. The rules are
 * the contact directory service's; these prove the v3 layer asks for Contact directories write plus manage
 * on the workspace, and answers the rules with the published problems.
 *
 * Each test makes the directories and workspaces it changes, so no test depends on another's leftovers.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));
// The audit entries the operations queue; the audit log's own storage is not part of this test.
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(() => Promise.resolve()),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
  vi.mocked(queueAuditEvent).mockClear();
});

describe("the surveys that target a directory", () => {
  test("are listed per linked workspace, a scheduled one as paused, with Contact directories read", async () => {
    const [busy, quiet] = [await createWorkspace("Busy"), await createWorkspace("Quiet")];
    const directory = await createDirectory([busy, quiet]);
    const running = await createTargetedSurvey(busy, directory.id, "Running");
    const scheduled = await createTargetedSurvey(busy, directory.id, "Scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    const reader = await makeKey("reader", READ, [
      { workspaceId: busy, permission: "read" },
      { workspaceId: quiet, permission: "read" },
    ]);

    const response = await targetedSurveysOf(apiKeyAuth(reader), directory.id);

    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: unknown };
    expect(zContactDirectoryTargetedSurveys.parse(data)).toEqual({
      workspaces: [
        {
          workspaceId: busy,
          surveys: [
            { id: running.surveyId, name: "Running", status: "inProgress" },
            { id: scheduled.surveyId, name: "Scheduled", status: "paused" },
          ],
          totalCount: 2,
          hiddenCount: 0,
        },
        { workspaceId: quiet, surveys: [], totalCount: 0, hiddenCount: 0 },
      ],
    });
  });

  test("name only surveys the caller could read elsewhere: the rest are counted per workspace", async () => {
    const [readable, unreadable] = [await createWorkspace("Readable"), await createWorkspace("Unreadable")];
    const directory = await createDirectory([readable, unreadable]);
    const shared = await createTargetedSurvey(readable, directory.id, "Shared");
    const restricted = await createTargetedSurvey(readable, directory.id, "Restricted secret");
    await restrict(restricted.surveyId);
    const elsewhere = await createTargetedSurvey(unreadable, directory.id, "Unreadable secret");
    await createTargetedSurvey(unreadable, directory.id, "Unreadable secret 2");

    const directoryOnly = apiKeyAuth(await makeKey("directory-only", READ));
    const oneWorkspace = apiKeyAuth(
      await makeKey("one-workspace", READ, [{ workspaceId: readable, permission: "manage" }])
    );

    const onlyDirectory = await targetedSurveysOf(directoryOnly, directory.id);
    expect(onlyDirectory.status).toBe(200);
    const text = await onlyDirectory.clone().text();
    for (const secret of ["Shared", "Restricted secret", "Unreadable secret", elsewhere.surveyId]) {
      expect(text).not.toContain(secret);
    }
    const counts = (await onlyDirectory.json()) as { data: unknown };
    expect(zContactDirectoryTargetedSurveys.parse(counts.data)).toEqual({
      workspaces: expect.arrayContaining([
        { workspaceId: readable, surveys: [], totalCount: 2, hiddenCount: 2 },
        { workspaceId: unreadable, surveys: [], totalCount: 2, hiddenCount: 2 },
      ]),
    });

    const withWorkspace = (await (await targetedSurveysOf(oneWorkspace, directory.id)).json()) as {
      data: unknown;
    };
    expect(zContactDirectoryTargetedSurveys.parse(withWorkspace.data)).toEqual({
      workspaces: expect.arrayContaining([
        {
          workspaceId: readable,
          surveys: [{ id: shared.surveyId, name: "Shared", status: "inProgress" }],
          totalCount: 2,
          hiddenCount: 1,
        },
        { workspaceId: unreadable, surveys: [], totalCount: 2, hiddenCount: 2 },
      ]),
    });

    // An Owner reads every workspace and every survey of the organization: nothing is hidden.
    const asOwner = (await (await targetedSurveysOf(owner(), directory.id)).json()) as {
      data: { workspaces: { hiddenCount: number; surveys: unknown[] }[] };
    };
    expect(asOwner.data.workspaces.map(({ hiddenCount, surveys }) => [hiddenCount, surveys.length])).toEqual([
      [0, 2],
      [0, 2],
    ]);
  });

  test("need Contact directories read: workspace permissions alone are refused, like an unknown directory", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const workspaceOnly = apiKeyAuth(
      await makeKey("workspace-only", NONE, [{ workspaceId, permission: "manage" }])
    );

    expect(await outcomeOf(await targetedSurveysOf(workspaceOnly, directory.id))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await targetedSurveysOf(owner(), "clunknown0000000000000000"))).toEqual({
      status: 403,
      code: "forbidden",
    });
    entitlement.contacts = false;
    expect((await targetedSurveysOf(owner(), directory.id)).status).toBe(403);
  });

  test("a directory read after an unlink with keep no longer lists the workspace", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    await createTargetedSurvey(workspaceId, directory.id, "Running");
    await unlink(owner(), directory.id, workspaceId, "keep");

    const response = await getV3ContactDirectory({ contactDirectoryId: directory.id, ...context(owner()) });
    expect(await workspaceIdsOf(response)).toEqual([]);
    const targeted = (await (await targetedSurveysOf(owner(), directory.id)).json()) as {
      data: { workspaces: unknown[] };
    };
    expect(targeted.data.workspaces).toEqual([]);
  });
});
