import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import type { TV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  CONTACT_IN_SHARED_DIRECTORY_MESSAGE,
  ContactInSharedDirectoryError,
  deleteContactOfWorkspace,
} from "@/modules/ee/contacts/lib/contacts";
import {
  type TDirectoryContactWriteRefusal,
  createDirectoryContact,
  updateDirectoryContact,
} from "@/modules/ee/contacts/lib/directory-contact-writes";
import { type TV3ContactRow, V3_CONTACT_SELECT } from "../serializers";
import { createV3Contact, deleteV3Contact, getV3Contact, patchV3Contact } from "./contact-operations";
import type { TV3CreateContactBody, TV3PatchContactBody } from "./write-schemas";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

// The gate (any linked workspace, the licence, the write budget) is proven by the integration suites;
// here it only grants or refuses.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));

// The shared writes run against the database in `contact-operations.*.integration.test.ts`; here they are
// seams, and the error classes stay real.
vi.mock("@/modules/ee/contacts/lib/directory-contact-writes", () => ({
  createDirectoryContact: vi.fn(),
  updateDirectoryContact: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contacts")>()),
  deleteContactOfWorkspace: vi.fn(),
}));

const contactDirectoryId = "clcd0000000000000000000001";
const contactId = "clct0000000000000000000001";
const organizationId = "clorg000000000000000000001";
const workspaceId = "clws0000000000000000000001";
const requestId = "req_1";
const instance = "/api/v3/contact-directories/x/contacts";

const access = (): TV3ContactDirectoryContents => ({
  contactDirectoryId,
  organizationId,
  matchingKey: "email",
  workspaceIds: [workspaceId, "clws0000000000000000000002"],
});

const storedAt = new Date("2026-04-21T10:00:00.000Z");

const contactRow = (email = "ada@example.com", updatedAt = storedAt): TV3ContactRow => ({
  id: contactId,
  createdAt: storedAt,
  updatedAt,
  attributes: [
    {
      value: email,
      valueNumber: null,
      valueDate: null,
      attributeKey: { key: "email", name: "Email", dataType: "string" },
    },
  ],
});

const serialized = (email = "ada@example.com", updatedAt = storedAt) => ({
  id: contactId,
  createdAt: storedAt.toISOString(),
  updatedAt: updatedAt.toISOString(),
  userId: null,
  email,
  firstName: null,
  lastName: null,
  attributes: [{ key: "email", name: "Email", dataType: "string", value: email }],
});

const newAuditLog = (): TV3AuditLog => ({
  action: "created",
  targetType: "contact",
  userId: "unknown",
  userType: "api",
  targetId: "unknown",
  organizationId: "unknown",
  status: "failure",
  apiUrl: `http://localhost${instance}`,
});

const context = (auditLog?: TV3AuditLog) => ({
  authentication: null,
  requestId,
  instance,
  ...(auditLog ? { auditLog } : {}),
});

const forbidden = () => problemForbidden(requestId, undefined, instance);

describe("contact operations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(access());
  });

  describe("createV3Contact", () => {
    const create = (attributes: TV3CreateContactBody["attributes"], auditLog?: TV3AuditLog) =>
      createV3Contact({ contactDirectoryId, body: { attributes }, ...context(auditLog) });

    test("creates in strict mode through the first authorized workspace and audits the contact", async () => {
      vi.mocked(createDirectoryContact).mockResolvedValue({ ok: true, data: contactRow() });
      const auditLog = newAuditLog();

      const response = await create({ email: "ada@example.com" }, auditLog);

      expect(response.status).toBe(201);
      expect(response.headers.get("Location")).toBe(
        `/api/v3/contact-directories/${contactDirectoryId}/contacts/${contactId}`
      );
      expect(await response.json()).toEqual({ data: serialized() });
      expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
        null,
        contactDirectoryId,
        "write",
        requestId,
        instance
      );
      expect(createDirectoryContact).toHaveBeenCalledWith(
        expect.objectContaining({
          directory: { id: contactDirectoryId, matchingKey: "email" },
          workspaceId,
          attributes: { email: "ada@example.com" },
          mode: "strict",
        })
      );
      expect(auditLog).toMatchObject({ organizationId, targetId: contactId, newObject: serialized() });
      expect(auditLog.oldObject).toBeUndefined();
    });

    test("the write reads the created contact back in its transaction", async () => {
      vi.mocked(createDirectoryContact).mockResolvedValue({ ok: true, data: contactRow() });
      await create({ email: "ada@example.com" });

      const { read } = vi.mocked(createDirectoryContact).mock.calls[0][0];
      const findUniqueOrThrow = vi.fn().mockResolvedValue(contactRow());
      await read({ contact: { findUniqueOrThrow } } as never, contactId);
      expect(findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: contactId }, select: V3_CONTACT_SELECT });
    });

    test("answers the gate's refusal and writes nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

      const response = await create({ email: "ada@example.com" });

      expect(response.status).toBe(403);
      expect(createDirectoryContact).not.toHaveBeenCalled();
    });

    test("an invalid email for an email directory answers 422 before the write", async () => {
      const response = await create({ email: "not-an-email" });

      expect(response.status).toBe(422);
      expect((await response.json()).invalid_params).toEqual([
        { name: "attributes.email", reason: "Invalid email format" },
      ]);
      expect(createDirectoryContact).not.toHaveBeenCalled();
    });

    test.each<[string, TDirectoryContactWriteRefusal, number, Record<string, unknown>]>([
      [
        "identity_required",
        { reason: "identity_required", key: "email" },
        422,
        {
          invalid_params: [
            expect.objectContaining({ name: "attributes.email", code: "missing_required_field" }),
          ],
        },
      ],
      [
        "value_taken",
        { reason: "value_taken", key: "email" },
        409,
        { code: "contact_attribute_value_taken", details: { attribute: "email" } },
      ],
      [
        "unknown_keys",
        { reason: "unknown_keys", keys: ["plan", "seats"] },
        422,
        {
          invalid_params: [
            expect.objectContaining({ name: "attributes.plan", code: "invalid_reference" }),
            expect.objectContaining({ name: "attributes.seats", code: "invalid_reference" }),
          ],
        },
      ],
      [
        "invalid_values",
        { reason: "invalid_values", issues: [{ key: "seats", message: "Not a number" }] },
        422,
        { invalid_params: [{ name: "attributes.seats", reason: "Not a number" }] },
      ],
    ])("a %s refusal is answered %i", async (_name, refusal, status, body) => {
      vi.mocked(createDirectoryContact).mockResolvedValue({ ok: false, refusal });
      const auditLog = newAuditLog();

      // An empty identity is the shared write's refusal, not this operation's own check.
      const response = await create({ email: "" }, auditLog);

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject(body);
      expect(auditLog.newObject).toBeUndefined();
    });

    test("the workspace leaving the directory meanwhile answers the uniform 403", async () => {
      vi.mocked(createDirectoryContact).mockRejectedValue(new ContactDirectoryMissingError());

      const response = await create({ email: "ada@example.com" });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("an unexpected write error is mapped to 500", async () => {
      vi.mocked(createDirectoryContact).mockRejectedValue(new DatabaseError("boom"));

      const response = await create({ email: "ada@example.com" });

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain("boom");
    });
  });

  describe("getV3Contact", () => {
    test("returns the contact of the directory after a read gate", async () => {
      vi.mocked(prisma.contact.findFirst, { partial: true }).mockResolvedValue(contactRow());

      const response = await getV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: serialized() });
      expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
        null,
        contactDirectoryId,
        "read",
        requestId,
        instance
      );
      expect(prisma.contact.findFirst).toHaveBeenCalledWith({
        where: { id: contactId, directoryId: contactDirectoryId },
        select: V3_CONTACT_SELECT,
      });
    });

    test("answers the gate's refusal and reads nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

      const response = await getV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(403);
      expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    });

    test("a contact outside the directory answers the uniform 403", async () => {
      vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);

      const response = await getV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("maps an unexpected error to 500", async () => {
      vi.mocked(prisma.contact.findFirst).mockRejectedValue(new DatabaseError("boom"));

      const response = await getV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(500);
    });
  });

  describe("patchV3Contact", () => {
    const patch = (body: TV3PatchContactBody, auditLog?: TV3AuditLog) =>
      patchV3Contact({ contactDirectoryId, contactId, body, ...context(auditLog) });

    test("merges the attributes and audits the contact before and after", async () => {
      const savedAt = new Date("2026-04-22T10:00:00.000Z");
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: true,
        data: { before: contactRow(), after: contactRow("grace@example.com", savedAt) },
      });
      const auditLog = newAuditLog();

      const response = await patch({ attributes: { email: "grace@example.com" } }, auditLog);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: serialized("grace@example.com", savedAt) });
      const args = vi.mocked(updateDirectoryContact).mock.calls[0][0];
      expect(args).toMatchObject({
        directory: { id: contactDirectoryId, matchingKey: "email" },
        workspaceId,
        contactId,
        attributes: { email: "grace@example.com" },
      });
      expect(args).not.toHaveProperty("expectedUpdatedAt");
      expect(auditLog).toMatchObject({
        organizationId,
        targetId: contactId,
        oldObject: serialized(),
        newObject: serialized("grace@example.com", savedAt),
      });
    });

    test("passes expectedUpdatedAt as a date, and reads the contact back in the transaction", async () => {
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: true,
        data: { before: contactRow(), after: contactRow() },
      });

      await patch({ attributes: { plan: "pro" }, expectedUpdatedAt: storedAt.toISOString() });

      const args = vi.mocked(updateDirectoryContact).mock.calls[0][0];
      expect(args.expectedUpdatedAt).toEqual(storedAt);
      const findUniqueOrThrow = vi.fn().mockResolvedValue(contactRow());
      await args.read({ contact: { findUniqueOrThrow } } as never, contactId);
      expect(findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: contactId }, select: V3_CONTACT_SELECT });
    });

    test("answers the gate's refusal and writes nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

      const response = await patch({ attributes: { plan: "pro" } });

      expect(response.status).toBe(403);
      expect(updateDirectoryContact).not.toHaveBeenCalled();
    });

    test("an invalid email answers 422 before the write", async () => {
      const response = await patch({ attributes: { email: "nope" } });

      expect(response.status).toBe(422);
      expect(updateDirectoryContact).not.toHaveBeenCalled();
    });

    test("a contact outside the directory answers the uniform 403", async () => {
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: false,
        refusal: { reason: "contact_not_found" },
      });

      const response = await patch({ attributes: { plan: "pro" } });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("a refusal it has no answer for answers 500", async () => {
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: false,
        refusal: { reason: "bogus" },
      } as unknown as Awaited<ReturnType<typeof updateDirectoryContact>>);

      expect((await patch({ attributes: { plan: "pro" } })).status).toBe(500);
    });

    test("a stale expectedUpdatedAt answers 409 with both timestamps", async () => {
      const current = new Date("2026-04-23T10:00:00.000Z");
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: false,
        refusal: { reason: "stale", currentUpdatedAt: current },
      });
      const auditLog = newAuditLog();

      const response = await patch(
        { attributes: { plan: "pro" }, expectedUpdatedAt: storedAt.toISOString() },
        auditLog
      );

      expect(response.status).toBe(409);
      const problem = await response.json();
      expect(problem.details).toEqual({
        expectedUpdatedAt: storedAt.toISOString(),
        currentUpdatedAt: current.toISOString(),
      });
      expect(problem.detail).toContain(current.toISOString());
      expect(auditLog.oldObject).toBeUndefined();
    });

    test("removing the identity (null) is left to the shared write's refusal", async () => {
      vi.mocked(updateDirectoryContact).mockResolvedValue({
        ok: false,
        refusal: { reason: "identity_required", key: "email" },
      });

      const response = await patch({ attributes: { email: null } });

      expect(response.status).toBe(422);
      expect(updateDirectoryContact).toHaveBeenCalled();
    });

    test("the workspace leaving the directory meanwhile answers the uniform 403", async () => {
      vi.mocked(updateDirectoryContact).mockRejectedValue(new ContactDirectoryMissingError());

      const response = await patch({ attributes: { plan: "pro" } });

      expect(response.status).toBe(403);
    });

    test("an unexpected write error is mapped to 500", async () => {
      vi.mocked(updateDirectoryContact).mockRejectedValue(new DatabaseError("boom"));

      const response = await patch({ attributes: { plan: "pro" } });

      expect(response.status).toBe(500);
    });
  });

  describe("deleteV3Contact", () => {
    test("deletes through the first authorized workspace and audits the contact as removed", async () => {
      vi.mocked(deleteContactOfWorkspace).mockResolvedValue(contactRow());
      const auditLog = newAuditLog();

      const response = await deleteV3Contact({ contactDirectoryId, contactId, ...context(auditLog) });

      expect(response.status).toBe(204);
      expect(response.headers.get("X-Request-Id")).toBe(requestId);
      expect(deleteContactOfWorkspace).toHaveBeenCalledWith(contactId, workspaceId, expect.any(Function));
      expect(auditLog).toMatchObject({ organizationId, targetId: contactId, oldObject: serialized() });
      expect(auditLog.newObject).toBeUndefined();
    });

    test("the delete reads the contact under its lock", async () => {
      vi.mocked(deleteContactOfWorkspace).mockResolvedValue(contactRow());
      await deleteV3Contact({ contactDirectoryId, contactId, ...context() });

      const readLocked = vi.mocked(deleteContactOfWorkspace).mock.calls[0][2];
      const findUnique = vi.fn().mockResolvedValue(contactRow());
      await readLocked({ contact: { findUnique } } as never, contactId);
      expect(findUnique).toHaveBeenCalledWith({ where: { id: contactId }, select: V3_CONTACT_SELECT });
    });

    test("answers the gate's refusal and deletes nothing", async () => {
      vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

      const response = await deleteV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(403);
      expect(deleteContactOfWorkspace).not.toHaveBeenCalled();
    });

    test("a contact in a shared directory answers 409 contact_in_shared_directory", async () => {
      vi.mocked(deleteContactOfWorkspace).mockRejectedValue(new ContactInSharedDirectoryError());
      const auditLog = newAuditLog();

      const response = await deleteV3Contact({ contactDirectoryId, contactId, ...context(auditLog) });

      expect(response.status).toBe(409);
      const problem = await response.json();
      expect(problem.code).toBe("contact_in_shared_directory");
      expect(problem.detail).toBe(CONTACT_IN_SHARED_DIRECTORY_MESSAGE);
      expect(auditLog.oldObject).toBeUndefined();
    });

    test("a contact outside the directory answers the uniform 403", async () => {
      vi.mocked(deleteContactOfWorkspace).mockRejectedValue(new ResourceNotFoundError("contact", contactId));

      const response = await deleteV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("forbidden");
    });

    test("an unexpected delete error is mapped to 500", async () => {
      vi.mocked(deleteContactOfWorkspace).mockRejectedValue(new DatabaseError("boom"));

      const response = await deleteV3Contact({ contactDirectoryId, contactId, ...context() });

      expect(response.status).toBe(500);
    });
  });
});
