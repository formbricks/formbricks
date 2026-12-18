import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ContactAttributeKey, Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { findSegmentsUsingAttributeKey } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import {
  ContactAttributeKeyInUseError,
  ContactAttributeKeyLimitError,
  ContactAttributeKeyStaleError,
  ContactAttributeKeyTakenError,
  createContactAttributeKey,
  deleteContactAttributeKey,
  getContactAttributeKeyById,
  getContactAttributeKeys,
  getContactAttributeKeysOfDirectory,
  updateContactAttributeKey,
  updateContactAttributeKeyReturningBefore,
} from "./contact-attribute-keys";
import { ContactDirectoryMissingError, requireWorkspaceContactDirectory } from "./contact-directory";

vi.mock("@/modules/ee/contacts/segments/lib/attribute-key-use", () => ({
  findSegmentsUsingAttributeKey: vi.fn(),
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    contactAttributeKey: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));
vi.mock("react", () => ({ cache: <T>(fn: T) => fn }));
vi.mock("./contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./contact-directory")>();
  const requireWorkspaceContactDirectory = vi.fn();
  return {
    ...actual,
    requireWorkspaceContactDirectory,
    // The writes run under the workspace's lock in a transaction; here, on the mocked client, with the
    // directory `requireWorkspaceContactDirectory` answers (or its error).
    withWorkspaceDirectory: vi.fn(
      async (workspaceId: string, write: (tx: unknown, directory: unknown) => Promise<unknown>) =>
        write(
          (await import("@formbricks/database")).prisma,
          await requireWorkspaceContactDirectory(workspaceId)
        )
    ),
  };
});

const workspaceId = "workspace-1";
/** The keys a workspace sees: every key of its directory, never filtered on `key.workspaceId`. */
const directoryScope = { directory: { workspaces: { some: { id: workspaceId } } } };

describe("getContactAttributeKeys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A directory's default keys have no workspace, and in a shared directory a key keeps the workspace
  // that created it: both are listed, under the caller's workspace.
  test("returns every key of the workspace's directory, reported under the caller's workspace", async () => {
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([
      { id: "id-1", key: "email" },
      { id: "id-2", key: "plan" },
    ] as unknown as ContactAttributeKey[]);

    const result = await getContactAttributeKeys(workspaceId);

    expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith({
      where: directoryScope,
      select: expect.not.objectContaining({ directoryId: true, workspaceId: true }),
    });
    expect(result).toEqual([
      { id: "id-1", key: "email", workspaceId },
      { id: "id-2", key: "plan", workspaceId },
    ]);
  });

  test("returns empty array if none found", async () => {
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([]);
    const result = await getContactAttributeKeys(workspaceId);
    expect(result).toEqual([]);
  });
});

describe("getContactAttributeKeysOfDirectory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A directory's default keys have no workspace, and in a shared directory a key keeps the workspace
  // that created it; both are keys of every workspace on the directory.
  test("returns every key of the directory, whatever workspace it came from", async () => {
    const keys = [
      { id: "id-1", key: "userId", dataType: "string" },
      { id: "id-2", key: "plan", dataType: "string" },
    ];
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue(
      keys as unknown as ContactAttributeKey[]
    );

    const result = await getContactAttributeKeysOfDirectory("directory-1");

    expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith({
      where: { directoryId: "directory-1" },
      select: { id: true, key: true, dataType: true },
    });
    expect(result).toEqual(keys);
  });
});

describe("getContactAttributeKeyById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns a key of the workspace's directory, under the caller's workspace", async () => {
    const id = "cak-1";
    const key = { id, type: "custom", name: "Email", description: "Customer email" };
    vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(key as unknown as ContactAttributeKey);

    const result = await getContactAttributeKeyById(id, workspaceId);

    expect(prisma.contactAttributeKey.findFirst).toHaveBeenCalledWith({
      where: { id, ...directoryScope },
      select: { id: true, type: true, name: true, description: true },
    });
    expect(result).toEqual({ ...key, workspaceId });
  });

  test("returns null for a key outside the workspace's directory", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(null);
    const result = await getContactAttributeKeyById("foreign-id", workspaceId);
    expect(result).toBeNull();
  });
});

describe("createContactAttributeKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({
      id: "directory-1",
      matchingKey: "email",
    });
  });

  test("creates a custom key in the workspace's directory, with the workspace as its origin", async () => {
    const data = { workspaceId, key: "company" };
    const created = { id: "cak-2", key: data.key, name: "Company", description: null, type: "custom" };
    vi.mocked(prisma.contactAttributeKey.create).mockResolvedValue(created as unknown as ContactAttributeKey);

    const result = await createContactAttributeKey(data);

    expect(prisma.contactAttributeKey.create).toHaveBeenCalledWith({
      data: {
        key: data.key,
        name: "Company",
        description: null,
        directoryId: "directory-1",
        workspaceId,
        type: "custom",
      },
      select: expect.not.objectContaining({ directoryId: true }),
    });
    expect(result).toEqual({ ...created, workspaceId });
  });

  test("creates nothing for a workspace with no directory", async () => {
    vi.mocked(requireWorkspaceContactDirectory).mockRejectedValue(new ContactDirectoryMissingError());

    await expect(createContactAttributeKey({ workspaceId, key: "company" })).rejects.toThrow(
      ContactDirectoryMissingError
    );
    expect(prisma.contactAttributeKey.create).not.toHaveBeenCalled();
  });

  test("keeps empty string description (does not coalesce to null)", async () => {
    const data = { workspaceId, key: "notes", description: "" };
    vi.mocked(prisma.contactAttributeKey.create).mockResolvedValue({
      id: "cak-3",
      key: data.key,
      name: data.key,
      description: "",
      type: "custom",
    } as unknown as ContactAttributeKey);

    await createContactAttributeKey(data);

    expect(prisma.contactAttributeKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          description: "",
        }),
      })
    );
  });

  test("throws ContactAttributeKeyTakenError, an InvalidInputError, on unique constraint violation", async () => {
    const err = Object.assign(new Error("Unique constraint failed"), {
      code: PrismaErrorType.UniqueConstraintViolation,
    });
    vi.mocked(prisma.contactAttributeKey.create).mockRejectedValue(err);

    const result = createContactAttributeKey({ workspaceId, key: "email" });
    await expect(result).rejects.toThrow(ContactAttributeKeyTakenError);
    await expect(result).rejects.toThrow(InvalidInputError);
    await expect(result).rejects.toThrow("Attribute key already exists");
  });

  test("refuses a key past maxKeys, counted in the directory, and creates nothing", async () => {
    vi.mocked(prisma.contactAttributeKey.count).mockResolvedValue(150);

    await expect(
      createContactAttributeKey({ workspaceId, key: "company" }, { maxKeys: 150 })
    ).rejects.toThrow(ContactAttributeKeyLimitError);
    expect(prisma.contactAttributeKey.count).toHaveBeenCalledWith({ where: { directoryId: "directory-1" } });
    // Counted under the directory's cap lock, taken before the count (ENG-7746).
    expect(vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.contactAttributeKey.count).mock.invocationCallOrder[0]
    );
    expect(prisma.contactAttributeKey.create).not.toHaveBeenCalled();
  });

  test("creates the key one under maxKeys", async () => {
    vi.mocked(prisma.contactAttributeKey.count).mockResolvedValue(149);
    vi.mocked(prisma.contactAttributeKey.create).mockResolvedValue({
      id: "cak-4",
    } as unknown as ContactAttributeKey);

    await createContactAttributeKey({ workspaceId, key: "company" }, { maxKeys: 150 });

    expect(prisma.contactAttributeKey.create).toHaveBeenCalled();
  });

  test("doesn't count the keys without maxKeys", async () => {
    vi.mocked(prisma.contactAttributeKey.create).mockResolvedValue({
      id: "cak-5",
    } as unknown as ContactAttributeKey);

    await createContactAttributeKey({ workspaceId, key: "company" });

    expect(prisma.contactAttributeKey.count).not.toHaveBeenCalled();
  });

  test("throws InvalidInputError when key is reserved for future defaults", async () => {
    await expect(createContactAttributeKey({ workspaceId, key: "user_id" })).rejects.toThrow(
      InvalidInputError
    );
    expect(prisma.contactAttributeKey.create).not.toHaveBeenCalled();
  });

  test("rethrows unknown prisma error codes", async () => {
    const err = Object.assign(new Error("Some prisma error"), {
      code: "P2016", // a Prisma code the service does not handle → must be rethrown as-is
    });
    vi.mocked(prisma.contactAttributeKey.create).mockRejectedValue(err);

    try {
      await createContactAttributeKey({ workspaceId, key: "x" });
      throw new Error("Expected createContactAttributeKey to throw");
    } catch (caught) {
      expect(caught).toBe(err);
    }
  });
});

/** The key row the write locks (`SELECT … FOR UPDATE`), or none. */
const lockedKey = (row: { key?: string; type: string; updatedAt?: Date } | null) =>
  vi
    .mocked(prisma.$queryRaw)
    .mockResolvedValue(row ? [{ key: "plan", updatedAt: new Date("2026-11-20T14:12:00.000Z"), ...row }] : []);

const keyLock = () => {
  const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0];
  return Prisma.sql(strings as TemplateStringsArray, ...values);
};

describe("updateContactAttributeKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({
      id: "directory-1",
      matchingKey: "email",
    });
  });

  test("throws ResourceNotFoundError for a key outside the workspace's directory", async () => {
    lockedKey(null);

    await expect(updateContactAttributeKey("foreign-id", workspaceId, { name: "New" })).rejects.toThrow(
      ResourceNotFoundError
    );
    expect(keyLock().sql).toContain('"directoryId" = ?');
    expect(keyLock().sql).toContain("FOR NO KEY UPDATE");
    expect(keyLock().values).toEqual(["foreign-id", "directory-1"]);
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("throws OperationNotAllowedError when trying to update a default key", async () => {
    lockedKey({ type: "default" });

    await expect(updateContactAttributeKey("default-id", workspaceId, { name: "New" })).rejects.toThrow(
      OperationNotAllowedError
    );
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("throws ContactAttributeKeyStaleError when expectedUpdatedAt no longer holds", async () => {
    lockedKey({ type: "custom", updatedAt: new Date("2026-11-20T14:15:00.000Z") });

    const result = updateContactAttributeKey(
      "custom-id",
      workspaceId,
      { name: "New" },
      { expectedUpdatedAt: new Date("2026-11-20T14:12:00.000Z") }
    );

    await expect(result).rejects.toThrow(ContactAttributeKeyStaleError);
    await expect(result).rejects.toMatchObject({ currentUpdatedAt: new Date("2026-11-20T14:15:00.000Z") });
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("updates a non-default key, clearing a description with null", async () => {
    const id = "custom-id";
    lockedKey({ type: "custom" });
    const updated = { id, key: "plan", type: "custom", name: "Plan", description: null };
    vi.mocked(prisma.contactAttributeKey.update).mockResolvedValue(updated as unknown as ContactAttributeKey);

    const result = await updateContactAttributeKey(
      id,
      workspaceId,
      { name: "Plan", description: null },
      { expectedUpdatedAt: new Date("2026-11-20T14:12:00.000Z") }
    );

    expect(prisma.contactAttributeKey.update).toHaveBeenCalledWith({
      where: { id },
      data: { name: "Plan", description: null },
      select: expect.any(Object),
    });
    expect(result).toEqual({ ...updated, workspaceId });
  });

  test("returns the key as it was, read after the key's lock, and as saved", async () => {
    const id = "custom-id";
    lockedKey({ type: "custom" });
    const before = { id, key: "plan", type: "custom", name: "Plan", description: "Old" };
    const after = { ...before, name: "Tier" };
    vi.mocked(prisma.contactAttributeKey.findUniqueOrThrow).mockResolvedValue(
      before as unknown as ContactAttributeKey
    );
    vi.mocked(prisma.contactAttributeKey.update).mockResolvedValue(after as unknown as ContactAttributeKey);

    const result = await updateContactAttributeKeyReturningBefore(id, workspaceId, { name: "Tier" });

    expect(result).toEqual({ before: { ...before, workspaceId }, after: { ...after, workspaceId } });
    const lockOrder = vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0];
    const readOrder = vi.mocked(prisma.contactAttributeKey.findUniqueOrThrow).mock.invocationCallOrder[0];
    const updateOrder = vi.mocked(prisma.contactAttributeKey.update).mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(readOrder);
    expect(readOrder).toBeLessThan(updateOrder);
  });
});

describe("deleteContactAttributeKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({
      id: "directory-1",
      matchingKey: "email",
    });
    vi.mocked(findSegmentsUsingAttributeKey).mockResolvedValue(null);
  });

  test("throws ResourceNotFoundError for a key outside the workspace's directory", async () => {
    lockedKey(null);

    await expect(deleteContactAttributeKey("foreign-id", workspaceId)).rejects.toThrow(ResourceNotFoundError);
    expect(findSegmentsUsingAttributeKey).not.toHaveBeenCalled();
    expect(prisma.contactAttributeKey.delete).not.toHaveBeenCalled();
  });

  test("throws OperationNotAllowedError when trying to delete a default key", async () => {
    lockedKey({ type: "default" });

    await expect(deleteContactAttributeKey("default-id", workspaceId)).rejects.toThrow(
      OperationNotAllowedError
    );
    expect(prisma.contactAttributeKey.delete).not.toHaveBeenCalled();
  });

  test("refuses a key a segment uses, naming the segments, and deletes nothing", async () => {
    lockedKey({ type: "custom", key: "plan" });
    vi.mocked(findSegmentsUsingAttributeKey).mockResolvedValue({
      segments: [{ id: "seg-1", title: "Enterprise" }],
      segmentCount: 3,
      surveyTargetingCount: 2,
    });

    const result = deleteContactAttributeKey("custom-id", workspaceId);

    await expect(result).rejects.toThrow(ContactAttributeKeyInUseError);
    await expect(result).rejects.toThrow(
      'This attribute key is used by the segments "Enterprise" and 2 more and the targeting of 2 surveys, so it was not deleted. Remove it from their filters first.'
    );
    expect(findSegmentsUsingAttributeKey).toHaveBeenCalledWith(prisma, "directory-1", "plan");
    expect(prisma.contactAttributeKey.delete).not.toHaveBeenCalled();
  });

  test("names one survey's targeting alone in the singular", async () => {
    lockedKey({ type: "custom" });
    vi.mocked(findSegmentsUsingAttributeKey).mockResolvedValue({
      segments: [],
      segmentCount: 0,
      surveyTargetingCount: 1,
    });

    await expect(deleteContactAttributeKey("custom-id", workspaceId)).rejects.toThrow(
      "This attribute key is used by the targeting of 1 survey, so it was not deleted."
    );
  });

  test("deletes a non-default key no segment uses", async () => {
    const id = "custom-id";
    lockedKey({ type: "custom" });
    const deleted = { id, key: "plan", type: "custom", name: "Plan", description: null };
    vi.mocked(prisma.contactAttributeKey.delete).mockResolvedValue(deleted as unknown as ContactAttributeKey);

    const result = await deleteContactAttributeKey(id, workspaceId);

    expect(prisma.contactAttributeKey.delete).toHaveBeenCalledWith({
      where: { id },
      select: expect.any(Object),
    });
    expect(result).toEqual({ ...deleted, workspaceId });
  });
});
