import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
} from "@formbricks/types/errors";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import {
  ContactAttributeKeyInUseError,
  ContactAttributeKeyLimitError,
  ContactAttributeKeyStaleError,
  ContactAttributeKeyTakenError,
  createContactAttributeKey,
  deleteContactAttributeKey,
  updateContactAttributeKeyReturningBefore,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  createV3ContactAttributeKey,
  deleteV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "./key-operations";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: { contactAttributeKey: { findFirst: vi.fn() } },
}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

// The gate (any linked workspace, the licence, the write budget) is proven by the integration suites;
// here it only grants or refuses.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));

// The app's key rules run against the database (`key-operations.integration.test.ts`); here the writes
// are seams and the error classes stay real.
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-attribute-keys")>()),
  createContactAttributeKey: vi.fn(),
  updateContactAttributeKeyReturningBefore: vi.fn(),
  deleteContactAttributeKey: vi.fn(),
}));

const contactDirectoryId = "clcd0000000000000000000001";
const contactAttributeKeyId = "clak0000000000000000000001";
const organizationId = "clorg000000000000000000001";
const workspaceId = "clws0000000000000000000001";
const requestId = "req_1";
const instance = "/api/v3/contact-directories/x/contact-attribute-keys";

const access = {
  contactDirectoryId,
  organizationId,
  matchingKey: "email" as const,
  workspaceIds: [workspaceId, "clws0000000000000000000002"],
};

const storedAt = new Date("2026-04-21T10:00:00.000Z");

const keyRow = (overrides: Record<string, unknown> = {}) => ({
  id: contactAttributeKeyId,
  createdAt: storedAt,
  updatedAt: storedAt,
  isUnique: false,
  key: "plan",
  name: "Plan",
  description: "Subscription plan",
  type: "custom",
  dataType: "string",
  ...overrides,
});

const serialized = (overrides: Record<string, unknown> = {}) => ({
  id: contactAttributeKeyId,
  key: "plan",
  name: "Plan",
  description: "Subscription plan",
  type: "custom",
  dataType: "string",
  isUnique: false,
  createdAt: storedAt.toISOString(),
  updatedAt: storedAt.toISOString(),
  ...overrides,
});

const newAuditLog = (): TV3AuditLog =>
  ({ action: "created", targetType: "contactAttributeKey" }) as unknown as TV3AuditLog;

const context = (auditLog?: TV3AuditLog) => ({
  authentication: null,
  requestId,
  instance,
  ...(auditLog ? { auditLog } : {}),
});

const address = { contactDirectoryId, contactAttributeKeyId };

describe("key operations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue({
      ...access,
      workspaceIds: [...access.workspaceIds],
    } as never);
  });

  describe("getV3ContactAttributeKey", () => {
    test("returns the key of the directory, uncached, after a read gate", async () => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(keyRow() as never);

      const response = await getV3ContactAttributeKey({ ...address, ...context() });

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("X-Request-Id")).toBe(requestId);
      expect(await response.json()).toEqual({ data: serialized() });
      expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
        null,
        contactDirectoryId,
        "read",
        requestId,
        instance
      );
      expect(prisma.contactAttributeKey.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: contactAttributeKeyId }),
        })
      );
    });

    test("answers the gate's refusal and reads nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(
        problemForbidden(requestId, undefined, instance)
      );

      const response = await getV3ContactAttributeKey({ ...address, ...context() });

      expect(response.status).toBe(403);
      expect(prisma.contactAttributeKey.findFirst).not.toHaveBeenCalled();
    });

    test("a key outside the directory answers the uniform 403", async () => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(null);

      const response = await getV3ContactAttributeKey({ ...address, ...context() });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("maps an unexpected error to a 500 problem", async () => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockRejectedValue(new DatabaseError("boom"));

      const response = await getV3ContactAttributeKey({ ...address, ...context() });

      expect(response.status).toBe(500);
    });
  });

  describe("createV3ContactAttributeKey", () => {
    const body = { key: "plan", name: "Plan", dataType: "string" as const };

    test("creates through the first authorized workspace, held to the directory and its cap", async () => {
      vi.mocked(createContactAttributeKey).mockResolvedValue(keyRow({ description: null }) as never);
      const auditLog = newAuditLog();

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context(auditLog) });

      expect(response.status).toBe(201);
      expect(response.headers.get("Location")).toBe(
        `/api/v3/contact-directories/${contactDirectoryId}/contact-attribute-keys/${contactAttributeKeyId}`
      );
      expect(await response.json()).toEqual({ data: serialized({ description: null }) });
      expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
        null,
        contactDirectoryId,
        "write",
        requestId,
        instance
      );
      expect(createContactAttributeKey).toHaveBeenCalledWith(
        { workspaceId, key: "plan", name: "Plan", description: null, dataType: "string" },
        { expectedDirectoryId: contactDirectoryId, maxKeys: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT }
      );
      expect(auditLog).toMatchObject({
        organizationId,
        targetId: contactAttributeKeyId,
        newObject: serialized({ description: null }),
      });
      expect(auditLog.oldObject).toBeUndefined();
    });

    test("passes the description through and runs without an audit log", async () => {
      vi.mocked(createContactAttributeKey).mockResolvedValue(keyRow() as never);

      const response = await createV3ContactAttributeKey({
        contactDirectoryId,
        body: { ...body, description: "Subscription plan" },
        ...context(),
      });

      expect(response.status).toBe(201);
      expect(vi.mocked(createContactAttributeKey).mock.calls[0][0]).toMatchObject({
        description: "Subscription plan",
      });
    });

    test("answers the gate's refusal and writes nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(
        problemForbidden(requestId, undefined, instance)
      );

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context() });

      expect(response.status).toBe(403);
      expect(createContactAttributeKey).not.toHaveBeenCalled();
    });

    test("a key the directory has answers 409 contact_attribute_key_taken", async () => {
      vi.mocked(createContactAttributeKey).mockRejectedValue(new ContactAttributeKeyTakenError("plan"));
      const auditLog = newAuditLog();

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context(auditLog) });

      expect(response.status).toBe(409);
      const problem = await response.json();
      expect(problem.code).toBe("contact_attribute_key_taken");
      expect(problem.detail).toContain('"plan"');
      expect(auditLog.newObject).toBeUndefined();
    });

    test("a directory at its cap answers 422 limit_exceeded on key", async () => {
      vi.mocked(createContactAttributeKey).mockRejectedValue(new ContactAttributeKeyLimitError(150));

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context() });

      expect(response.status).toBe(422);
      const problem = await response.json();
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({
          name: "key",
          code: "limit_exceeded",
          reason: expect.stringContaining("150"),
        }),
      ]);
    });

    test("a reserved key answers 422 with the rule's message", async () => {
      vi.mocked(createContactAttributeKey).mockRejectedValue(new InvalidInputError("reserved key"));

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context() });

      expect(response.status).toBe(422);
      expect((await response.json()).invalid_params).toEqual([{ name: "key", reason: "reserved key" }]);
    });

    test("the workspace leaving the directory meanwhile answers the uniform 403", async () => {
      vi.mocked(createContactAttributeKey).mockRejectedValue(new ContactDirectoryMissingError());

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context() });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("an unexpected write error is mapped, not leaked", async () => {
      vi.mocked(createContactAttributeKey).mockRejectedValue(new DatabaseError("boom"));

      const response = await createV3ContactAttributeKey({ contactDirectoryId, body, ...context() });

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain("boom");
    });
  });

  describe("patchV3ContactAttributeKey", () => {
    const patch = (body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
      patchV3ContactAttributeKey({ ...address, body, ...context(auditLog) });

    beforeEach(() => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(keyRow() as never);
    });

    test("writes the changed fields and audits both sides as read under the lock", async () => {
      const savedAt = new Date("2026-04-22T10:00:00.000Z");
      vi.mocked(updateContactAttributeKeyReturningBefore).mockResolvedValue({
        before: keyRow({ name: "Plan (locked)" }),
        after: keyRow({ name: "Tier", description: null, updatedAt: savedAt }),
      } as never);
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

    test("a matching expectedUpdatedAt is repeated under the key's lock", async () => {
      vi.mocked(updateContactAttributeKeyReturningBefore).mockResolvedValue({
        before: keyRow(),
        after: keyRow({ name: "Tier" }),
      } as never);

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
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(
        keyRow({ type: "default", key: "email", name: "Email", description: null }) as never
      );

      const response = await patch({ name: "E-mail", description: "Work email" });

      expect(response.status).toBe(422);
      const params = (await response.json()).invalid_params;
      expect(params.map((p: { name: string }) => p.name)).toEqual(["name", "description"]);
      expect(params[0].reason).toContain("Default contact attribute keys");
      expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
    });

    test("echoing a default key's stored values changes nothing and is not refused", async () => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(
        keyRow({ type: "default", key: "email", name: "Email", description: null }) as never
      );
      const auditLog = newAuditLog();

      const response = await patch({ name: "Email", description: null }, auditLog);

      expect(response.status).toBe(200);
      expect((await response.json()).data.name).toBe("Email");
      expect(updateContactAttributeKeyReturningBefore).not.toHaveBeenCalled();
      expect(auditLog.newObject).toBeUndefined();
    });

    test("answers the gate's refusal and reads nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(
        problemForbidden(requestId, undefined, instance)
      );

      const response = await patch({ name: "Tier" });

      expect(response.status).toBe(403);
      expect(prisma.contactAttributeKey.findFirst).not.toHaveBeenCalled();
    });

    test("a key outside the directory answers the uniform 403", async () => {
      vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(null);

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
      vi.mocked(deleteContactAttributeKey).mockResolvedValue(keyRow() as never);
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
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(
        problemForbidden(requestId, undefined, instance)
      );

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
});
