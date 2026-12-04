import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError } from "@formbricks/types/errors";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import {
  getContactDirectory,
  getContactDirectoryOrganizationId,
  listContactDirectoriesPage,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import {
  authentication,
  contactDirectoryId,
  context,
  directory,
  forbidden,
  grantAccess,
  grantDirectory,
  instance,
  notEntitled,
  organizationId,
  requestId,
} from "./__fixtures__/contact-directory-operations";
import { getV3ContactDirectory, listV3ContactDirectories } from "./operations";

vi.mock("server-only", () => ({}));

// The real permission, licence and service behaviour is proven by `operations.integration.test.ts`; here
// they are seams.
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
    vi.mocked(listContactDirectoriesPage).mockResolvedValueOnce([directory, second]);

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

    vi.mocked(listContactDirectoriesPage).mockResolvedValueOnce([second]);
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
    vi.mocked(getContactDirectory).mockResolvedValue(directory);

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
