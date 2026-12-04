import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryChangedError,
  ContactDirectoryNameTakenError,
} from "@/modules/ee/contacts/directories/lib/directory-errors";
import {
  createContactDirectory,
  getContactDirectory,
  getContactDirectoryOrganizationId,
  listContactDirectoriesPage,
  updateContactDirectory,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import {
  archiveV3ContactDirectory,
  createV3ContactDirectory,
  getV3ContactDirectory,
  listV3ContactDirectories,
  patchV3ContactDirectory,
  restoreV3ContactDirectory,
} from "./operations";

vi.mock("server-only", () => ({}));

// The real permission, licence and service behaviour is proven by `operations.integration.test.ts` and
// `write-operations.integration.test.ts`; here they are seams.
vi.mock("@/app/api/v3/lib/organization-access", () => ({
  requireV3ContactDirectoriesAccess: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/contacts-entitlement", () => ({ assertV3ContactsEnabled: vi.fn() }));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: vi.fn() }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));
vi.mock("@/modules/ee/contacts/directories/lib/directory-service", () => ({
  createContactDirectory: vi.fn(),
  getContactDirectory: vi.fn(),
  getContactDirectoryOrganizationId: vi.fn(),
  listContactDirectoriesPage: vi.fn(),
  updateContactDirectory: vi.fn(),
}));

// Cursors bind to a fingerprint; the global setup fakes createHash, which would make every fingerprint equal.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const organizationId = "clorg123456789012345678901";
const contactDirectoryId = "clcd1234567890123456789012";
const workspaceId = "clws1234567890123456789012";
const otherWorkspaceId = "clws2234567890123456789012";
const authentication = { user: { id: "clus1234567890123456789012" } } as unknown as TV3Authentication;
const requestId = "req_1";
const instance = "/api/v3/contact-directories";

const directory = {
  id: contactDirectoryId,
  name: "Customers",
  matchingKey: "email",
  isArchived: false,
  createdAt: "2026-04-21T10:00:00.000Z",
  updatedAt: "2026-04-21T10:00:00.000Z",
  workspaces: [{ id: workspaceId, name: "Main" }],
};

const context = () => ({ authentication, requestId, instance });
const auditLog = () => ({ organizationId: "", targetId: "" }) as unknown as TV3AuditLog;
const forbidden = () => new Response("refused", { status: 403 });
const notEntitled = () => new Response("not entitled", { status: 403 });

const grantAccess = () => vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });
const grantDirectory = () => {
  vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
  grantAccess();
  vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("listV3ContactDirectories", () => {
  const list = (query: { limit: number; cursor?: string }) =>
    listV3ContactDirectories({ ...context(), query: { organizationId, ...query } });

  test("returns the organization's page and a cursor that reads the next one", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    const second = { ...directory, id: "clcd2234567890123456789012", createdAt: "2026-04-22T10:00:00.000Z" };
    vi.mocked(listContactDirectoriesPage).mockResolvedValueOnce([directory, second] as never);

    const first = await list({ limit: 1 });

    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.data).toEqual([directory]);
    expect(body.meta.limit).toBe(1);
    expect(typeof body.meta.nextCursor).toBe("string");
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "read",
      requestId,
      instance
    );
    expect(listContactDirectoriesPage).toHaveBeenCalledWith({ organizationId, limit: 1, after: null });

    vi.mocked(listContactDirectoriesPage).mockResolvedValueOnce([second] as never);
    const next = await list({ limit: 1, cursor: body.meta.nextCursor });

    expect(next.status).toBe(200);
    expect((await next.json()).meta.nextCursor).toBeNull();
    expect(listContactDirectoriesPage).toHaveBeenLastCalledWith({
      organizationId,
      limit: 1,
      after: { createdAt: new Date("2026-04-21T10:00:00.000Z"), id: contactDirectoryId },
    });
  });

  test("a malformed cursor is a 400 naming the cursor, before any read", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);

    const response = await list({ limit: 10, cursor: "%%%%" });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([{ name: "cursor", reason: "The cursor is invalid." }]);
    expect(listContactDirectoriesPage).not.toHaveBeenCalled();
  });

  test("a refused permission answers as is and reads nothing", async () => {
    const refused = forbidden();
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue(refused);

    expect(await list({ limit: 10 })).toBe(refused);
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
    expect(listContactDirectoriesPage).not.toHaveBeenCalled();
  });

  test("an organization without the Contacts licence gets the licence refusal", async () => {
    grantAccess();
    const refusal = notEntitled();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(refusal);

    expect(await list({ limit: 10 })).toBe(refusal);
    expect(listContactDirectoriesPage).not.toHaveBeenCalled();
  });

  test("a database failure is a 500", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(listContactDirectoriesPage).mockRejectedValue(new DatabaseError("down"));

    expect((await list({ limit: 10 })).status).toBe(500);
  });
});

describe("getV3ContactDirectory", () => {
  const get = () => getV3ContactDirectory({ ...context(), contactDirectoryId });

  test("returns the directory read in its own organization", async () => {
    grantDirectory();
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);

    const response = await get();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(directory);
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "read",
      requestId,
      instance
    );
    expect(getContactDirectory).toHaveBeenCalledWith(organizationId, contactDirectoryId);
  });

  test("an unknown directory is a 403 before any permission check", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
    expect(requireV3ContactDirectoriesAccess).not.toHaveBeenCalled();
  });

  test("a refused permission answers before the licence is checked", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    const refused = forbidden();
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue(refused);

    expect(await get()).toBe(refused);
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
  });

  test("an organization without the licence gets the licence refusal", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    grantAccess();
    const refusal = notEntitled();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(refusal);

    expect(await get()).toBe(refusal);
    expect(getContactDirectory).not.toHaveBeenCalled();
  });

  test("a directory gone between the checks and the read is a 403", async () => {
    grantDirectory();
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await get()).status).toBe(403);
  });

  test("an unexpected failure is a 500", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockRejectedValue(new Error("boom"));

    expect((await get()).status).toBe(500);
  });
});

describe("createV3ContactDirectory", () => {
  const body = { organizationId, name: "Customers", matchingKey: "email" as const };

  test("creates the directory, links the managed workspaces and audits it", async () => {
    grantAccess();
    vi.mocked(getV3AuthorizationActor).mockReturnValue({ type: "user", id: "clus1234567890123456789012" });
    vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockResolvedValue([workspaceId, otherWorkspaceId]);
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(createContactDirectory).mockResolvedValue({ id: contactDirectoryId });
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);
    const log = auditLog();

    const response = await createV3ContactDirectory({
      ...context(),
      auditLog: log,
      body: { ...body, workspaceIds: [workspaceId, otherWorkspaceId, workspaceId] },
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/contact-directories/${contactDirectoryId}`);
    expect((await response.json()).data).toEqual(directory);
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "write",
      requestId,
      instance
    );
    expect(lookupAuthorizedWorkspaceIdsAmong).toHaveBeenCalledWith(
      { type: "user", id: "clus1234567890123456789012" },
      "manage",
      expect.any(Promise)
    );
    await expect(vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mock.calls[0][2]).resolves.toEqual([
      workspaceId,
      otherWorkspaceId,
    ]);
    expect(createContactDirectory).toHaveBeenCalledWith({
      organizationId,
      name: "Customers",
      matchingKey: "email",
      workspaceIds: [workspaceId, otherWorkspaceId],
    });
    expect(log).toMatchObject({
      organizationId,
      targetId: contactDirectoryId,
      newObject: { name: "Customers", matchingKey: "email", workspaceIds: [workspaceId] },
    });
  });

  test("a directory without workspaces skips the manage lookup and works without an audit log", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(createContactDirectory).mockResolvedValue({ id: contactDirectoryId });
    vi.mocked(getContactDirectory).mockResolvedValue({ ...directory, workspaces: [] } as never);

    const response = await createV3ContactDirectory({ ...context(), body });

    expect(response.status).toBe(201);
    expect(lookupAuthorizedWorkspaceIdsAmong).not.toHaveBeenCalled();
    expect(createContactDirectory).toHaveBeenCalledWith(expect.objectContaining({ workspaceIds: [] }));
  });

  test("a workspace the caller can't manage is a 403 and nothing is created", async () => {
    grantAccess();
    vi.mocked(getV3AuthorizationActor).mockReturnValue({ type: "apiKey", id: "clak1234567890123456789012" });
    vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockResolvedValue([workspaceId]);

    const response = await createV3ContactDirectory({
      ...context(),
      body: { ...body, workspaceIds: [workspaceId, otherWorkspaceId] },
    });

    expect(response.status).toBe(403);
    expect(assertV3ContactsEnabled).not.toHaveBeenCalled();
    expect(createContactDirectory).not.toHaveBeenCalled();
  });

  test("without an actor no workspace counts as managed", async () => {
    grantAccess();
    vi.mocked(getV3AuthorizationActor).mockReturnValue(null);

    const response = await createV3ContactDirectory({
      ...context(),
      body: { ...body, workspaceIds: [workspaceId] },
    });

    expect(response.status).toBe(403);
    expect(lookupAuthorizedWorkspaceIdsAmong).not.toHaveBeenCalled();
    expect(createContactDirectory).not.toHaveBeenCalled();
  });

  test("a refused permission answers as is", async () => {
    const refused = forbidden();
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue(refused);

    expect(await createV3ContactDirectory({ ...context(), body })).toBe(refused);
    expect(createContactDirectory).not.toHaveBeenCalled();
  });

  test("an organization without the licence gets the licence refusal", async () => {
    grantAccess();
    const refusal = notEntitled();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(refusal);

    expect(await createV3ContactDirectory({ ...context(), body })).toBe(refusal);
    expect(createContactDirectory).not.toHaveBeenCalled();
  });

  test("a directory gone right after its creation is a 403", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(createContactDirectory).mockResolvedValue({ id: contactDirectoryId });
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await createV3ContactDirectory({ ...context(), body })).status).toBe(403);
  });

  test("a taken name is the service's 409", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(createContactDirectory).mockRejectedValue(new ContactDirectoryNameTakenError());

    const response = await createV3ContactDirectory({ ...context(), body });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("contact_directory_name_taken");
  });

  test("an error that isn't a directory rule takes the standard mapping", async () => {
    grantAccess();
    vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
    vi.mocked(createContactDirectory).mockRejectedValue(new DatabaseError("down"));

    expect((await createV3ContactDirectory({ ...context(), body })).status).toBe(500);
  });
});

describe("patchV3ContactDirectory", () => {
  const change = {
    previous: { name: "Customers" },
    next: { name: "Clients" },
  };
  const patch = (body: Record<string, unknown>, log?: TV3AuditLog) =>
    patchV3ContactDirectory({ ...context(), auditLog: log, contactDirectoryId, body });

  test("renames the directory under expectedUpdatedAt and audits the change", async () => {
    grantDirectory();
    vi.mocked(updateContactDirectory).mockResolvedValue(change as never);
    vi.mocked(getContactDirectory).mockResolvedValue({ ...directory, name: "Clients" } as never);
    const log = auditLog();

    const response = await patch({ name: "Clients", expectedUpdatedAt: "2026-04-21T10:00:00.000Z" }, log);

    expect(response.status).toBe(200);
    expect((await response.json()).data.name).toBe("Clients");
    expect(requireV3ContactDirectoriesAccess).toHaveBeenCalledWith(
      authentication,
      organizationId,
      "write",
      requestId,
      instance
    );
    // Without matchingKey or isArchived there is nothing read-only to compare.
    expect(getContactDirectory).toHaveBeenCalledTimes(1);
    expect(updateContactDirectory).toHaveBeenCalledWith({
      organizationId,
      directoryId: contactDirectoryId,
      name: "Clients",
      expectedUpdatedAt: new Date("2026-04-21T10:00:00.000Z"),
    });
    expect(log).toMatchObject({
      organizationId,
      targetId: contactDirectoryId,
      oldObject: change.previous,
      newObject: change.next,
    });
  });

  test("matchingKey and isArchived sent back unchanged are accepted", async () => {
    grantDirectory();
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);
    vi.mocked(updateContactDirectory).mockResolvedValue(change as never);

    const response = await patch({ name: "Clients", matchingKey: "email", isArchived: false });

    expect(response.status).toBe(200);
    expect(updateContactDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Clients", expectedUpdatedAt: undefined })
    );
  });

  test("a changed matchingKey or isArchived is a 422 read_only_field and nothing is written", async () => {
    grantDirectory();
    vi.mocked(getContactDirectory).mockResolvedValue(directory as never);

    const response = await patch({ matchingKey: "userId", isArchived: true });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.detail).toBe("Only the name of a contact directory can be changed");
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "matchingKey", code: "read_only_field", identifier: "userId" }),
      expect.objectContaining({ name: "isArchived", code: "read_only_field" }),
    ]);
    expect(updateContactDirectory).not.toHaveBeenCalled();
  });

  test("a directory gone before the read-only check is a 403", async () => {
    grantDirectory();
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await patch({ isArchived: true })).status).toBe(403);
    expect(updateContactDirectory).not.toHaveBeenCalled();
  });

  test("an unknown directory is a 403", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(null);

    expect((await patch({ name: "Clients" })).status).toBe(403);
    expect(updateContactDirectory).not.toHaveBeenCalled();
  });

  test("a stale expectedUpdatedAt is the service's 409 with both timestamps", async () => {
    grantDirectory();
    vi.mocked(updateContactDirectory).mockRejectedValue(
      new ContactDirectoryChangedError(
        new Date("2026-04-21T10:00:00.000Z"),
        new Date("2026-04-21T11:00:00.000Z")
      )
    );

    const response = await patch({ name: "Clients", expectedUpdatedAt: "2026-04-21T10:00:00.000Z" });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({
      expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
      currentUpdatedAt: "2026-04-21T11:00:00.000Z",
    });
  });
});

describe("archiveV3ContactDirectory and restoreV3ContactDirectory", () => {
  const change = { previous: { isArchived: false }, next: { isArchived: true } };

  test.each([
    ["archive", archiveV3ContactDirectory, true],
    ["restore", restoreV3ContactDirectory, false],
  ] as const)(
    "%s sets the archive state, audits it and returns the directory",
    async (_name, run, isArchived) => {
      grantDirectory();
      vi.mocked(updateContactDirectory).mockResolvedValue(change as never);
      vi.mocked(getContactDirectory).mockResolvedValue({ ...directory, isArchived } as never);
      const log = auditLog();

      const response = await run({ ...context(), auditLog: log, contactDirectoryId });

      expect(response.status).toBe(200);
      expect((await response.json()).data.isArchived).toBe(isArchived);
      expect(updateContactDirectory).toHaveBeenCalledWith({
        organizationId,
        directoryId: contactDirectoryId,
        isArchived,
      });
      expect(log).toMatchObject({
        organizationId,
        targetId: contactDirectoryId,
        oldObject: change.previous,
        newObject: change.next,
      });
    }
  );

  test("archiving a directory with workspaces is the service's 409", async () => {
    grantDirectory();
    vi.mocked(updateContactDirectory).mockRejectedValue(new ContactDirectoryArchiveHasWorkspacesError());

    const response = await archiveV3ContactDirectory({ ...context(), contactDirectoryId });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("contact_directory_archive_has_workspaces");
  });

  test("a refused permission answers as is and nothing is written", async () => {
    vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
    const refused = forbidden();
    vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue(refused);

    expect(await restoreV3ContactDirectory({ ...context(), contactDirectoryId })).toBe(refused);
    expect(updateContactDirectory).not.toHaveBeenCalled();
  });

  test("a directory gone after the write is a 403", async () => {
    grantDirectory();
    vi.mocked(updateContactDirectory).mockResolvedValue(change as never);
    vi.mocked(getContactDirectory).mockResolvedValue(null);

    expect((await archiveV3ContactDirectory({ ...context(), contactDirectoryId })).status).toBe(403);
  });
});
