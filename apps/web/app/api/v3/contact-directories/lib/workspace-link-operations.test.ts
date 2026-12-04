import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { DatabaseError } from "@formbricks/types/errors";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import {
  ContactDirectoryArchivedError,
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
  ContactDirectoryWorkspacesNotFoundError,
} from "@/modules/ee/contacts/directories/lib/directory-errors";
import {
  getContactDirectory,
  getContactDirectoryOrganizationId,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import {
  getContactDirectoryTargetedSurveys,
  linkWorkspaceToContactDirectory,
  unlinkWorkspaceFromContactDirectory,
} from "@/modules/ee/contacts/directories/lib/directory-workspace-links";
import { queuePausedSurveyAudits } from "./audit";
import { resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";
import {
  linkV3ContactDirectoryWorkspace,
  listV3ContactDirectoryTargetedSurveys,
  unlinkV3ContactDirectoryWorkspace,
} from "./workspace-link-operations";

vi.mock("server-only", () => ({}));

// The real permission, lock and link rules are proven by `workspace-links.integration.test.ts`; here they
// are seams.
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findMany: vi.fn() } } }));
vi.mock("@/app/api/v3/lib/organization-access", () => ({
  requireV3ContactDirectoriesAccess: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/contacts-entitlement", () => ({ assertV3ContactsEnabled: vi.fn() }));
vi.mock("@/app/api/v3/lib/auth", () => ({
  getV3AuthorizationActor: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
}));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));
vi.mock("@/modules/ee/contacts/directories/lib/directory-service", () => ({
  getContactDirectory: vi.fn(),
  getContactDirectoryOrganizationId: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/directories/lib/directory-workspace-links", () => ({
  getContactDirectoryTargetedSurveys: vi.fn(),
  linkWorkspaceToContactDirectory: vi.fn(),
  unlinkWorkspaceFromContactDirectory: vi.fn(),
}));
vi.mock("./audit", () => ({ queuePausedSurveyAudits: vi.fn() }));
vi.mock("./targeted-surveys-viewer", () => ({ resolveV3TargetedSurveysViewer: vi.fn() }));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const organizationId = "clorg123456789012345678901";
const contactDirectoryId = "clcd1234567890123456789012";
const workspaceId = "clws1234567890123456789012";
const linkedWorkspaceId = "clws2234567890123456789012";
const actor = { type: "user" as const, id: "clus1234567890123456789012" };
const authentication = { user: { id: actor.id } } as unknown as TV3Authentication;
const requestId = "req_1";
const instance = `/api/v3/contact-directories/${contactDirectoryId}/workspaces/${workspaceId}`;

const directory = {
  id: contactDirectoryId,
  name: "Customers",
  matchingKey: "email",
  isArchived: false,
  workspaces: [{ id: linkedWorkspaceId }, { id: workspaceId }],
};
const viewer = { readableWorkspaceIds: [workspaceId] };

const params = (auditLog?: TV3AuditLog) => ({
  authentication,
  requestId,
  instance,
  auditLog,
  contactDirectoryId,
  workspaceId,
});
const auditLog = () => ({ organizationId: "", targetId: "" }) as unknown as TV3AuditLog;

/** Contact directories write and the licence granted, and manage on the workspace in the same organization. */
const grantAll = () => {
  vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
  vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
  vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({ organizationId } as never);
  vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("linkV3ContactDirectoryWorkspace", () => {
  const change = {
    previous: { workspaceIds: [linkedWorkspaceId] },
    next: { workspaceIds: [linkedWorkspaceId, workspaceId] },
  };

  test("links the workspace with the caller's writable linked workspaces, audits it and returns the directory", async () => {
    grantAll();
    vi.mocked(getV3AuthorizationActor).mockReturnValue(actor);
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([{ id: linkedWorkspaceId }] as never);
    vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockResolvedValue([linkedWorkspaceId]);
    vi.mocked(linkWorkspaceToContactDirectory).mockResolvedValue(change as never);
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);
    const log = auditLog();

    const response = await linkV3ContactDirectoryWorkspace(params(log));

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(directory);
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "write",
      requestId,
      instance
    );
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "manage",
      requestId,
      instance
    );
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: { organizationId, contactDirectoryId },
      select: { id: true },
    });
    expect(lookupAuthorizedWorkspaceIdsAmong).toHaveBeenCalledWith(actor, "write", expect.any(Promise));
    await expect(vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mock.calls[0][2]).resolves.toEqual([
      linkedWorkspaceId,
    ]);
    expect(linkWorkspaceToContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      writableWorkspaceIds: [linkedWorkspaceId],
    });
    expect(log).toMatchObject({
      organizationId,
      targetId: contactDirectoryId,
      oldObject: change.previous,
      newObject: change.next,
    });
  });

  test("without an actor no linked workspace counts as writable", async () => {
    grantAll();
    vi.mocked(getV3AuthorizationActor).mockReturnValue(null);
    vi.mocked(linkWorkspaceToContactDirectory).mockResolvedValue(change as never);
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);

    const response = await linkV3ContactDirectoryWorkspace(params());

    expect(response.status).toBe(200);
    expect(lookupAuthorizedWorkspaceIdsAmong).not.toHaveBeenCalled();
    expect(linkWorkspaceToContactDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ writableWorkspaceIds: [] })
    );
  });

  test("a workspace the caller can't manage answers that refusal before the licence", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
    const refused = new Response("refused", { status: 403 });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(refused);

    expect(await linkV3ContactDirectoryWorkspace(params())).toBe(refused);
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
    expect(linkWorkspaceToContactDirectory).not.toHaveBeenCalled();
  });

  test("a workspace of another organization is the same 403", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({
      organizationId: "clorg223456789012345678901",
    } as never);

    const response = await linkV3ContactDirectoryWorkspace(params());

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
    expect(linkWorkspaceToContactDirectory).not.toHaveBeenCalled();
  });

  test("an unknown directory is a 403 and nothing else is checked", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(null);

    expect((await linkV3ContactDirectoryWorkspace(params())).status).toBe(403);
    expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
  });

  test("a workspace deleted since it was authorized is a 403, not the save's 422", async () => {
    grantAll();
    vi.mocked(linkWorkspaceToContactDirectory).mockRejectedValue(
      new ContactDirectoryWorkspacesNotFoundError([workspaceId])
    );

    const response = await linkV3ContactDirectoryWorkspace(params());

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("contents the caller can't write through any linked workspace are the indistinguishable 403", async () => {
    grantAll();
    vi.mocked(linkWorkspaceToContactDirectory).mockRejectedValue(
      new ContactDirectoryContentsNotWritableError()
    );

    expect((await linkV3ContactDirectoryWorkspace(params())).status).toBe(403);
  });

  test("an archived directory is the service's 409", async () => {
    grantAll();
    vi.mocked(linkWorkspaceToContactDirectory).mockRejectedValue(new ContactDirectoryArchivedError());

    const response = await linkV3ContactDirectoryWorkspace(params());

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("contact_directory_archived");
  });

  test("a directory gone after the link is a 403", async () => {
    grantAll();
    vi.mocked(linkWorkspaceToContactDirectory).mockResolvedValue(change as never);
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await linkV3ContactDirectoryWorkspace(params())).status).toBe(403);
  });
});

describe("unlinkV3ContactDirectoryWorkspace", () => {
  const change = (pausedSurveyIds: string[] = []) => ({
    previous: { workspaceIds: [workspaceId] },
    next: { workspaceIds: [], pausedSurveyIds },
  });

  test("without a targetedSurveys choice the unlink gets the caller as viewer, so it can refuse", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer as never);
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockResolvedValue(change() as never);
    const log = auditLog();

    const response = await unlinkV3ContactDirectoryWorkspace({ ...params(log), query: {} });

    expect(response.status).toBe(204);
    expect(resolveV3TargetedSurveysViewer).toHaveBeenCalledWith(authentication, organizationId, [
      workspaceId,
    ]);
    expect(unlinkWorkspaceFromContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      viewer,
    });
    expect(log).toMatchObject({ organizationId, targetId: contactDirectoryId, newObject: change().next });
    expect(queuePausedSurveyAudits).toHaveBeenCalledWith(log, [], requestId, expect.anything());
  });

  test("targetedSurveys=pause passes the choice, skips the viewer and audits the paused surveys", async () => {
    grantAll();
    const paused = ["clsv1234567890123456789012"];
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockResolvedValue(change(paused) as never);
    const log = auditLog();

    const response = await unlinkV3ContactDirectoryWorkspace({
      ...params(log),
      query: { targetedSurveys: "pause" },
    });

    expect(response.status).toBe(204);
    expect(resolveV3TargetedSurveysViewer).not.toHaveBeenCalled();
    expect(unlinkWorkspaceFromContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      targetedSurveys: "pause",
    });
    expect(queuePausedSurveyAudits).toHaveBeenCalledWith(log, paused, requestId, expect.anything());
  });

  test("targeted surveys without a choice are the service's 409 listing them", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer as never);
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockRejectedValue(
      new ContactDirectoryWorkspaceHasTargetedSurveysError(
        workspaceId,
        [{ id: "clsv1234567890123456789012", name: "NPS", status: "inProgress" }],
        { totalCount: 2, hiddenCount: 1 }
      )
    );

    const response = await unlinkV3ContactDirectoryWorkspace({ ...params(), query: {} });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("contact_directory_workspace_has_targeted_surveys");
    expect(body.details).toMatchObject({ workspaceId, totalCount: 2, hiddenCount: 1 });
    expect(queuePausedSurveyAudits).not.toHaveBeenCalled();
  });

  test("a workspace the caller can't manage is refused and nothing is unlinked", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
    const refused = new Response("refused", { status: 403 });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(refused);

    expect(await unlinkV3ContactDirectoryWorkspace({ ...params(), query: { targetedSurveys: "keep" } })).toBe(
      refused
    );
    expect(unlinkWorkspaceFromContactDirectory).not.toHaveBeenCalled();
  });

  test("an unexpected failure is a 500", async () => {
    grantAll();
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockRejectedValue(new DatabaseError("down"));

    const response = await unlinkV3ContactDirectoryWorkspace({
      ...params(),
      query: { targetedSurveys: "keep" },
    });

    expect(response.status).toBe(500);
  });
});

describe("listV3ContactDirectoryTargetedSurveys", () => {
  const list = () =>
    listV3ContactDirectoryTargetedSurveys({ authentication, requestId, instance, contactDirectoryId });

  test("lists each workspace's targeted surveys in v3's words: a scheduled survey is paused", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer as never);
    vi.mocked(getContactDirectoryTargetedSurveys).mockImplementation(async (_org, _dir, viewerFor) => {
      await viewerFor([workspaceId]);
      return {
        workspaces: [
          {
            workspaceId,
            surveys: [
              { id: "clsv1234567890123456789012", name: "NPS", status: "inProgress", extra: "dropped" },
              { id: "clsv2234567890123456789012", name: "Onboarding", status: "scheduled" },
            ],
            totalCount: 3,
            hiddenCount: 1,
          },
        ],
      } as never;
    });

    const response = await list();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      workspaces: [
        {
          workspaceId,
          surveys: [
            { id: "clsv1234567890123456789012", name: "NPS", status: "inProgress" },
            { id: "clsv2234567890123456789012", name: "Onboarding", status: "paused" },
          ],
          totalCount: 3,
          hiddenCount: 1,
        },
      ],
    });
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "read",
      requestId,
      instance
    );
    expect(getContactDirectoryTargetedSurveys).toHaveBeenCalledWith(
      organizationId,
      contactDirectoryId,
      expect.any(Function)
    );
    expect(resolveV3TargetedSurveysViewer).toHaveBeenCalledWith(authentication, organizationId, [
      workspaceId,
    ]);
    // Read needs no manage on any workspace.
    expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
  });

  test("an unknown directory is a 403", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(null);

    expect((await list()).status).toBe(403);
    expect(getContactDirectoryTargetedSurveys).not.toHaveBeenCalled();
  });

  test("an organization without the licence gets the licence refusal", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
    const refusal = new Response("not entitled", { status: 403 });
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(refusal);

    expect(await list()).toBe(refusal);
    expect(getContactDirectoryTargetedSurveys).not.toHaveBeenCalled();
  });

  test("a directory gone before the read is a 403", async () => {
    grantAll();
    vi.mocked(getContactDirectoryTargetedSurveys).mockResolvedValue(null);

    expect((await list()).status).toBe(403);
  });

  test("a database failure is a 500", async () => {
    grantAll();
    vi.mocked(getContactDirectoryTargetedSurveys).mockRejectedValue(new DatabaseError("down"));

    expect((await list()).status).toBe(500);
  });
});
