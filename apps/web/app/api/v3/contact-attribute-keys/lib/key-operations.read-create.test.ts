import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import {
  ContactAttributeKeyLimitError,
  ContactAttributeKeyTakenError,
  createContactAttributeKey,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  address,
  contactAttributeKeyId,
  contactDirectoryId,
  context,
  forbidden,
  grantDirectoryAccess,
  instance,
  keyRow,
  newAuditLog,
  organizationId,
  requestId,
  serialized,
  workspaceId,
} from "./__fixtures__/key-operations";
import { createV3ContactAttributeKey, getV3ContactAttributeKey } from "./key-operations";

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

describe("getV3ContactAttributeKey", () => {
  test("returns the key of the directory, uncached, after a read gate", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(keyRow());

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
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

    const response = await getV3ContactAttributeKey({ ...address, ...context() });

    expect(response.status).toBe(403);
    expect(prisma.contactAttributeKey.findFirst).not.toHaveBeenCalled();
  });

  test("a key outside the directory answers the uniform 403", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst, { partial: true }).mockResolvedValue(null);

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
    vi.mocked(createContactAttributeKey).mockResolvedValue(keyRow({ description: null }));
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
    vi.mocked(createContactAttributeKey).mockResolvedValue(keyRow());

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
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(forbidden());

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
