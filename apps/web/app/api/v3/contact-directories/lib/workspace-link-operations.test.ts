import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  ContactDirectoryArchivedError,
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryPauseUnwritableSurveysError,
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
import type { TTargetedSurveysViewer } from "@/modules/ee/contacts/directories/lib/directory-workspace-links";
import {
  auditLog,
  authentication,
  contactDirectoryId,
  directory as directoryFixture,
  directorySave,
  forbidden,
  grantAccess,
  otherWorkspaceId as linkedWorkspaceId,
  notEntitled,
  organizationId,
  requestId,
  userId,
  workspaceId,
} from "./__fixtures__/contact-directory-operations";
import { queuePausedSurveyAudits } from "./audit";
import { resolveV3DirectoryContentsWriteAccess } from "./contents-write-access";
import { resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";
import {
  linkV3ContactDirectoryWorkspace,
  listV3ContactDirectoryTargetedSurveys,
  unlinkV3ContactDirectoryWorkspace,
} from "./workspace-link-operations";

vi.mock("server-only", () => ({}));

// The real permission, lock and link rules are proven by `workspace-links.*.integration.test.ts`; here they
// are seams.
vi.mock("@/app/api/v3/lib/organization-access", () => ({
  requireV3ContactDirectoriesAccess: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/contacts-entitlement", () => ({ assertV3ContactsEnabled: vi.fn() }));
vi.mock("@/app/api/v3/lib/auth", () => ({ requireV3WorkspaceAccess: vi.fn() }));
vi.mock("./contents-write-access", () => ({ resolveV3DirectoryContentsWriteAccess: vi.fn() }));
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

const instance = `/api/v3/contact-directories/${contactDirectoryId}/workspaces/${workspaceId}`;

const directory = {
  ...directoryFixture,
  workspaces: [
    { id: linkedWorkspaceId, name: "Linked" },
    { id: workspaceId, name: "Main" },
  ],
};
const viewer: TTargetedSurveysViewer = {
  actor: { enforced: true, isOrganizationAdmin: false, kind: "user", userId },
  readableWorkspaceIds: [workspaceId],
  readableSurveyIds: null,
};

const params = (auditEntry?: TV3AuditLog) => ({
  authentication,
  requestId,
  instance,
  auditLog: auditEntry,
  contactDirectoryId,
  workspaceId,
});

/** Contact directories write and the licence granted, and manage on the workspace in the same organization. */
const grantAll = () => {
  vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
  grantAccess();
  vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({ workspaceId, organizationId });
  vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("linkV3ContactDirectoryWorkspace", () => {
  const change = directorySave(
    { workspaceIds: [linkedWorkspaceId] },
    { workspaceIds: [linkedWorkspaceId, workspaceId] }
  );

  test("links the workspace with the caller's contents write access, audits it and returns the directory", async () => {
    grantAll();
    const access = { writableWorkspaceIds: [linkedWorkspaceId], wholeOrganization: "denied" } as const;
    vi.mocked(resolveV3DirectoryContentsWriteAccess).mockResolvedValue(access);
    vi.mocked(linkWorkspaceToContactDirectory).mockResolvedValue(change);
    vi.mocked(getContactDirectory).mockResolvedValue(directory);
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
    expect(resolveV3DirectoryContentsWriteAccess).toHaveBeenCalledWith(authentication, organizationId);
    expect(linkWorkspaceToContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      access,
    });
    expect(log).toMatchObject({
      organizationId,
      targetId: contactDirectoryId,
      oldObject: change.previous,
      newObject: change.next,
    });
  });

  test("a workspace the caller can't manage answers that refusal before the licence", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    grantAccess();
    const refused = forbidden();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(refused);

    expect(await linkV3ContactDirectoryWorkspace(params())).toBe(refused);
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
    expect(linkWorkspaceToContactDirectory).not.toHaveBeenCalled();
  });

  test("a workspace of another organization is the same 403", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    grantAccess();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({
      workspaceId,
      organizationId: "clorg223456789012345678901",
    });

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

  test("contents the caller's access doesn't cover are the indistinguishable 403", async () => {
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
    vi.mocked(linkWorkspaceToContactDirectory).mockResolvedValue(change);
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await linkV3ContactDirectoryWorkspace(params())).status).toBe(403);
  });
});

describe("unlinkV3ContactDirectoryWorkspace", () => {
  const change = (pausedSurveyIds: string[] = []) =>
    directorySave({ workspaceIds: [workspaceId] }, { workspaceIds: [], pausedSurveyIds });

  test("without a targetedSurveys choice the unlink gets the caller as viewer, so it can refuse", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer);
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockResolvedValue(change());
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

  test("targetedSurveys=pause passes the choice with the caller as viewer, and audits the paused surveys", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer);
    const paused = ["clsv1234567890123456789012"];
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockResolvedValue(change(paused));
    const log = auditLog();

    const response = await unlinkV3ContactDirectoryWorkspace({
      ...params(log),
      query: { targetedSurveys: "pause" },
    });

    expect(response.status).toBe(204);
    expect(unlinkWorkspaceFromContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      targetedSurveys: "pause",
      viewer,
    });
    expect(queuePausedSurveyAudits).toHaveBeenCalledWith(log, paused, requestId, expect.anything());
  });

  test("targetedSurveys=keep passes the choice and skips the viewer", async () => {
    grantAll();
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockResolvedValue(change());

    const response = await unlinkV3ContactDirectoryWorkspace({
      ...params(),
      query: { targetedSurveys: "keep" },
    });

    expect(response.status).toBe(204);
    expect(resolveV3TargetedSurveysViewer).not.toHaveBeenCalled();
    expect(unlinkWorkspaceFromContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      targetedSurveys: "keep",
    });
  });

  test("a pause that would touch a survey the caller can't write is a 403 and pauses nothing", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer);
    vi.mocked(unlinkWorkspaceFromContactDirectory).mockRejectedValue(
      new ContactDirectoryPauseUnwritableSurveysError(workspaceId)
    );

    const response = await unlinkV3ContactDirectoryWorkspace({
      ...params(),
      query: { targetedSurveys: "pause" },
    });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toContain("surveys you can't change");
    expect(queuePausedSurveyAudits).not.toHaveBeenCalled();
  });

  test("targeted surveys without a choice are the service's 409 listing them", async () => {
    grantAll();
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer);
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
    grantAccess();
    const refused = forbidden();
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
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(resolveV3TargetedSurveysViewer).mockResolvedValue(viewer);
    // A field the service carries beyond the three v3 names is dropped from the answer.
    const nps = {
      id: "clsv1234567890123456789012",
      name: "NPS",
      status: "inProgress" as const,
      extra: "dropped",
    };
    vi.mocked(getContactDirectoryTargetedSurveys).mockImplementation(async (_org, _dir, viewerFor) => {
      await viewerFor([workspaceId]);
      return {
        workspaces: [
          {
            workspaceId,
            surveys: [nps, { id: "clsv2234567890123456789012", name: "Onboarding", status: "scheduled" }],
            totalCount: 3,
            hiddenCount: 1,
          },
        ],
      };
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
    grantAccess();
    const refusal = notEntitled();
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
