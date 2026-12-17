import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ContactAttributeKey, Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TContactAttributeKeyUpdateSchema } from "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/[contactAttributeKeyId]/types/contact-attribute-keys";
import {
  ContactAttributeKeyInUseError,
  deleteContactAttributeKey as deleteKeyOfWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  deleteContactAttributeKey,
  getContactAttributeKey,
  updateContactAttributeKey,
} from "../contact-attribute-key";

// Mock dependencies
vi.mock("@formbricks/database", () => ({
  prisma: {
    contactAttributeKey: {
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findMany: vi.fn(),
    },
    contactAttribute: {
      findMany: vi.fn(),
    },
    // The writes run in a transaction that locks the caller's workspace and reads its directory.
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) =>
      run((await import("@formbricks/database")).prisma)
    ),
    $executeRaw: vi.fn(),
    workspace: {
      findUnique: vi.fn(async () => ({ contactDirectory: { id: "directory-1", matchingKey: "email" } })),
    },
  },
}));

// The shared delete owns the lock and the "a segment names this key" refusal; its own suite covers it.
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-attribute-keys")>()),
  deleteContactAttributeKey: vi.fn(),
}));

// Mock data
const mockContactAttributeKey: ContactAttributeKey = {
  id: "cak123",
  key: "email",
  name: "Email",
  description: "User's email address",
  workspaceId: "workspace123",
  directoryId: "directory-1",
  isUnique: true,
  type: "default",
  dataType: "string",
  createdAt: new Date(),
  updatedAt: new Date(),
};

// What the update and delete `select` returns: no directoryId and no stored workspaceId.
const {
  directoryId: _directoryId,
  workspaceId: _workspaceId,
  ...selectedKeyFields
} = mockContactAttributeKey;
// The Prisma mock is typed with the full model; the production select returns only these fields.
const asSelected = (fields: typeof selectedKeyFields) => fields as unknown as ContactAttributeKey;

const mockUpdateInput: TContactAttributeKeyUpdateSchema = {
  name: "Email Address",
  description: "User's verified email address",
};

const prismaNotFoundError = new Prisma.PrismaClientKnownRequestError("Mock error message", {
  code: PrismaErrorType.RecordNotFound,
  clientVersion: "0.0.1",
});

const prismaUniqueConstraintError = new Prisma.PrismaClientKnownRequestError("Mock error message", {
  code: PrismaErrorType.UniqueConstraintViolation,
  clientVersion: "0.0.1",
});

describe("getContactAttributeKey", () => {
  test("returns ok if contact attribute key is found", async () => {
    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValueOnce(mockContactAttributeKey);
    const result = await getContactAttributeKey("cak123");
    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.data).toEqual(mockContactAttributeKey);
    }
    // The directory decides who may reach the key; the route reports the caller's workspace.
    expect(prisma.contactAttributeKey.findUnique).toHaveBeenCalledWith({
      where: { id: "cak123" },
      select: expect.objectContaining({ directoryId: true }),
    });
  });

  test("returns err if contact attribute key not found", async () => {
    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValueOnce(null);
    const result = await getContactAttributeKey("cak999");
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "not_found",
        details: [{ field: "contactAttributeKey", issue: "not found" }],
      });
    }
  });

  test("returns err on Prisma error", async () => {
    vi.mocked(prisma.contactAttributeKey.findUnique).mockRejectedValueOnce(new Error("DB error"));
    const result = await getContactAttributeKey("error");
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "internal_server_error",
        details: [{ field: "contactAttributeKey", issue: "DB error" }],
      });
    }
  });
});

describe("updateContactAttributeKey", () => {
  test("returns ok on successful update", async () => {
    const updatedKey = { ...selectedKeyFields, ...mockUpdateInput };
    vi.mocked(prisma.contactAttributeKey.update).mockResolvedValueOnce(asSelected(updatedKey));

    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([
      {
        id: "contact1",
        contactId: "contact1",
        createdAt: new Date(),
        updatedAt: new Date(),
        value: "test",
        attributeKeyId: "cak123",
        valueNumber: null,
        valueDate: null,
      },
      {
        id: "contact2",
        contactId: "contact2",
        createdAt: new Date(),
        updatedAt: new Date(),
        value: "test",
        attributeKeyId: "cak123",
        valueNumber: null,
        valueDate: null,
      },
    ]);

    const result = await updateContactAttributeKey("cak123", "caller-workspace", mockUpdateInput);
    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.data).toEqual({ ...updatedKey, workspaceId: "caller-workspace" });
      expect(result.data).not.toHaveProperty("directoryId");
    }
    // Only while the key is in the caller's workspace's directory.
    expect(prisma.contactAttributeKey.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "cak123", directoryId: "directory-1" } })
    );
  });

  test("returns not_found once the caller's workspace has no directory", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValueOnce({ contactDirectory: null } as never);

    const result = await updateContactAttributeKey("cak123", "caller-workspace", mockUpdateInput);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.type).toBe("not_found");
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("returns not_found if record does not exist", async () => {
    vi.mocked(prisma.contactAttributeKey.update).mockRejectedValueOnce(prismaNotFoundError);

    const result = await updateContactAttributeKey("cak999", "caller-workspace", mockUpdateInput);
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "not_found",
        details: [{ field: "contactAttributeKey", issue: "not found" }],
      });
    }
  });

  test("returns conflict error if key already exists", async () => {
    vi.mocked(prisma.contactAttributeKey.update).mockRejectedValueOnce(prismaUniqueConstraintError);

    const result = await updateContactAttributeKey("cak123", "caller-workspace", mockUpdateInput);
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "conflict",
        details: [{ field: "contactAttributeKey", issue: "Contact attribute key update conflict" }],
      });
    }
  });

  test("returns internal_server_error if other error occurs", async () => {
    vi.mocked(prisma.contactAttributeKey.update).mockRejectedValueOnce(new Error("Unknown error"));

    const result = await updateContactAttributeKey("cak123", "caller-workspace", mockUpdateInput);
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "internal_server_error",
        details: [{ field: "contactAttributeKey", issue: "Unknown error" }],
      });
    }
  });
});

describe("deleteContactAttributeKey", () => {
  test("deletes through the shared directory delete, which holds the key against segments", async () => {
    const deleted = { ...selectedKeyFields, workspaceId: "caller-workspace" };
    vi.mocked(deleteKeyOfWorkspaceDirectory).mockResolvedValueOnce(deleted);

    const result = await deleteContactAttributeKey("cak123", "caller-workspace");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({ ...selectedKeyFields, workspaceId: "caller-workspace" });
      expect(result.data).not.toHaveProperty("directoryId");
    }
    expect(deleteKeyOfWorkspaceDirectory).toHaveBeenCalledWith("cak123", "caller-workspace");
  });

  test("returns conflict when a segment of the directory names the key", async () => {
    vi.mocked(deleteKeyOfWorkspaceDirectory).mockRejectedValueOnce(
      new ContactAttributeKeyInUseError({
        segments: [{ id: "seg_1", title: "Pro customers" }],
        segmentCount: 1,
        surveyTargetingCount: 0,
      })
    );

    const result = await deleteContactAttributeKey("cak123", "caller-workspace");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.type).toBe("conflict");
      expect(result.error.details?.[0]).toMatchObject({ field: "contactAttributeKey" });
    }
  });

  test("returns not_found if record does not exist", async () => {
    vi.mocked(deleteKeyOfWorkspaceDirectory).mockRejectedValueOnce(prismaNotFoundError);

    const result = await deleteContactAttributeKey("cak999", "caller-workspace");
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "not_found",
        details: [{ field: "contactAttributeKey", issue: "not found" }],
      });
    }
  });

  test("returns internal_server_error on other errors", async () => {
    vi.mocked(deleteKeyOfWorkspaceDirectory).mockRejectedValueOnce(new Error("Delete error"));

    const result = await deleteContactAttributeKey("cak123", "caller-workspace");
    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error).toStrictEqual({
        type: "internal_server_error",
        details: [{ field: "contactAttributeKey", issue: "Delete error" }],
      });
    }
  });
});
