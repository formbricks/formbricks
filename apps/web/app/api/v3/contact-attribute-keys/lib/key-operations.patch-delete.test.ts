import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  ContactAttributeKeyInUseError,
  ContactAttributeKeyStaleError,
  deleteContactAttributeKey,
  updateContactAttributeKeyReturningBefore,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  address,
  contactAttributeKeyId,
  contactDirectoryId,
  context,
  forbidden,
  grantDirectoryAccess,
  keyRow,
  newAuditLog,
  organizationId,
  requestId,
  serialized,
  storedAt,
  workspaceId,
} from "./__fixtures__/key-operations";
import { deleteV3ContactAttributeKey, patchV3ContactAttributeKey } from "./key-operations";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

// The gate (any linked workspace, the licence, the write budget) is proven by the integration suites;
// here it only grants or refuses.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));

// The app's key rules run against the database (`key-operations.*.integration.test.ts`); here the writes
// are seams and the error classes stay real.
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-attribute-keys")>()),
  createContactAttributeKey: vi.fn(),
  updateContactAttributeKeyReturningBefore: vi.fn(),
  deleteContactAttributeKey: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  grantDirectoryAccess();
});

describe("patchV3ContactAttributeKey", () => {
  const patch = (body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
    patchV3ContactAttributeKey({ ...address, body, ...context(auditLog) });

  beforeEach(() => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(keyRow());
  });

  test("writes the changed fields and audits both sides as read under the lock", async () => {
    const savedAt = new Date("2026-04-22T10:00:00.000Z");
    vi.mocked(updateContactAttributeKeyReturningBefore).mockResolvedValue({
      before: keyRow({ name: "Plan (locked)" }),
      after: keyRow({ name: "Tier", description: null, updatedAt: savedAt }),
    });
    const auditLog = newAuditLog();

    const response = await patch(
      { name: "Tier", description: null, key: "plan", dataType: "string" },
      auditLog
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: serialized({ name: "Tier", description: null, updatedAt: savedAt.toISOString() }),
    });
    expect(updateContactAttributeKeyReturningBefore).toHaveBeenCalledWith(
      contactAttributeKeyId,
      workspaceId,
      { name: "Tier", description: null },
      { expectedDirectoryId: contactDirectoryId }
    );
    expect(auditLog).toMatchObject({
      organizationId,
      targetId: contactAttributeKeyId,
      oldObject: serialized({ name: "Plan (locked)" }),
      newObject: serialized({ name: "Tier", description: null, updatedAt: savedAt.toISOString() }),
    });
  });

  test("once anything changes, writes every supplied field, echoed ones included", async () => {
    // The stored row was read before the lock: a concurrent rename may have landed since, so the echoed
    // name is written too rather than diffed away against that read.
    vi.mocked(updateContactAttributeKeyReturningBefore).mockResolvedValue({
      before: keyRow(),
      after: keyRow({ description: "new" }),
    });

    const response = await patch({ name: "Plan", description: "new" });

    expect(response.status).toBe(200);
    expect(vi.mocked(updateContactAttributeKeyReturningBefore).mock.calls[0][2]).toEqual({
      name: "Plan",
      description: "new",
    });
  });

  test("a matching expectedUpdatedAt is repeated under the key's lock", async () => {
    vi.mocked(updateContactAttributeKeyReturningBefore).mockResolvedValue({
      before: keyRow(),
      after: keyRow({ name: "Tier" }),
    });

    const response = await patch({ name: "Tier", expectedUpdatedAt: storedAt.toISOString() });

    expect(response.status).toBe(200);
    expect(vi.mocked(updateContactAttributeKeyReturningBefore).mock.calls[0][3]).toEqual({
      expectedDirectoryId: contactDirectoryId,
      expectedUpdatedAt: storedAt,
    });
  });

  test("a stale expectedUpdatedAt answers 409 with both timestamps and writes nothing", async () => {
    const expected = "2026-04-20T10:00:00.000Z";

    const response = await patch({ name: "Tier", expectedUpdatedAt: expected });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({
      expectedUpdatedAt: expected,
      currentUpdatedAt: storedAt.toISOString(),
    });
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
  });

  test("a change committed between the check and the lock answers 409", async () => {
    const current = new Date("2026-04-23T10:00:00.000Z");
    vi.mocked(updateContactAttributeKeyReturningBefore).mockRejectedValue(
      new ContactAttributeKeyStaleError(current)
    );

    const response = await patch({ name: "Tier", expectedUpdatedAt: storedAt.toISOString() });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({
      expectedUpdatedAt: storedAt.toISOString(),
      currentUpdatedAt: current.toISOString(),
    });
  });

  test("a different key or dataType answers 422 read_only_field for each", async () => {
    const response = await patch({ key: "tier", dataType: "number" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      expect.objectContaining({ name: "key", code: "read_only_field" }),
      expect.objectContaining({ name: "dataType", code: "read_only_field" }),
    ]);
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
  });

  test("any change to a default key answers 422 read_only_field per field", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(
      keyRow({ type: "default", key: "email", name: "Email", description: null })
    );

    const response = await patch({ name: "E-mail", description: "Work email" });

    expect(response.status).toBe(422);
    const params: { name: string; reason: string }[] = (await response.json()).invalid_params;
    expect(params.map((p) => p.name)).toEqual(["name", "description"]);
    expect(params[0].reason).toContain("Default contact attribute keys");
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
  });

  test("a default key refuses only the fields that differ, not the echoed ones", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(
      keyRow({ type: "default", key: "email", name: "Email", description: null })
    );

    const response = await patch({ name: "Email", description: "Work email" });

    expect(response.status).toBe(422);
    const params: { name: string; reason: string }[] = (await response.json()).invalid_params;
    expect(params.map((p) => p.name)).toEqual(["description"]);
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
  });

  test("echoing a default key's stored values changes nothing and is not refused", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(
      keyRow({ type: "default", key: "email", name: "Email", description: null })
    );
    const auditLog = newAuditLog();

    const response = await patch({ name: "Email", description: null }, auditLog);

    expect(response.status).toBe(200);
    expect((await response.json()).data.name).toBe("Email");
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
    expect(auditLog.newObject).toBeUndefined();
  });

  test("answers the gate's refusal and reads nothing", async () => {
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

    const response = await patch({ name: "Tier" });

    expect(response.status).toBe(403);
    expect(prisma.contactAttributeKey.findFirst).not.toHaveBeenCalled();
  });

  test("a key outside the directory answers the uniform 403", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(null);

    const response = await patch({ name: "Tier" });

    expect(response.status).toBe(403);
    expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
  });

  test("a key deleted meanwhile answers the uniform 403", async () => {
    vi.mocked(updateContactAttributeKeyReturningBefore).mockRejectedValue(
      new ResourceNotFoundError("contactAttributeKey", contactAttributeKeyId)
    );

    const response = await patch({ name: "Tier" });

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("an unexpected write error is mapped to 500", async () => {
    vi.mocked(updateContactAttributeKeyReturningBefore).mockRejectedValue(new DatabaseError("boom"));

    const response = await patch({ name: "Tier" });

    expect(response.status).toBe(500);
  });
});

describe("deleteV3ContactAttributeKey", () => {
  test("deletes through the first authorized workspace and audits the key as removed", async () => {
    vi.mocked(deleteContactAttributeKey).mockResolvedValue(keyRow());
    const auditLog = newAuditLog();

    const response = await deleteV3ContactAttributeKey({ ...address, ...context(auditLog) });

    expect(response.status).toBe(204);
    expect(response.headers.get("X-Request-Id")).toBe(requestId);
    expect(deleteContactAttributeKey).toHaveBeenCalledWith(contactAttributeKeyId, workspaceId, {
      expectedDirectoryId: contactDirectoryId,
    });
    expect(auditLog).toMatchObject({
      organizationId,
      targetId: contactAttributeKeyId,
      oldObject: serialized(),
    });
    expect(auditLog.newObject).toBeUndefined();
  });

  test("answers the gate's refusal and deletes nothing", async () => {
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

    const response = await deleteV3ContactAttributeKey({ ...address, ...context() });

    expect(response.status).toBe(403);
    expect(deleteContactAttributeKey).not.toHaveBeenCalled();
  });

  test("a key segment filters use answers 409 contact_attribute_key_in_use naming them", async () => {
    const use = {
      segments: [{ id: "clsg0000000000000000000001", title: "Pro users" }],
      segmentCount: 1,
      surveyTargetingCount: 2,
    };
    vi.mocked(deleteContactAttributeKey).mockRejectedValue(new ContactAttributeKeyInUseError(use));
    const auditLog = newAuditLog();

    const response = await deleteV3ContactAttributeKey({ ...address, ...context(auditLog) });

    expect(response.status).toBe(409);
    const problem = await response.json();
    expect(problem.code).toBe("contact_attribute_key_in_use");
    expect(problem.details).toEqual(use);
    expect(problem.detail).toContain('"Pro users"');
    expect(auditLog.oldObject).toBeUndefined();
  });

  test("a default key answers 403 with the reason", async () => {
    vi.mocked(deleteContactAttributeKey).mockRejectedValue(new OperationNotAllowedError("default"));

    const response = await deleteV3ContactAttributeKey({ ...address, ...context() });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "Default contact attribute keys, such as email and userId, can't be deleted"
    );
  });

  test("a key outside the directory answers the uniform 403", async () => {
    vi.mocked(deleteContactAttributeKey).mockRejectedValue(
      new ResourceNotFoundError("contactAttributeKey", contactAttributeKeyId)
    );

    const response = await deleteV3ContactAttributeKey({ ...address, ...context() });

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("an unexpected delete error is mapped to 500", async () => {
    vi.mocked(deleteContactAttributeKey).mockRejectedValue(new DatabaseError("boom"));

    const response = await deleteV3ContactAttributeKey({ ...address, ...context() });

    expect(response.status).toBe(500);
  });
});
