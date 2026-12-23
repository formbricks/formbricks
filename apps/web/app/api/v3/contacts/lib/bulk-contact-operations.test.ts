import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError } from "@formbricks/types/errors";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import type { TV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  type TBulkContactRefusal,
  findBulkContactRowsRefusal,
  upsertDirectoryContactsBulk,
} from "@/modules/ee/contacts/lib/directory-contact-bulk-upsert";
import { bulkUpsertV3Contacts } from "./bulk-contact-operations";
import { V3_CONTACTS_BULK_MAX_ROWS } from "./limits";
import type { TV3BulkUpsertContactsBody } from "./write-schemas";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({ prisma: {} }));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

// The gate (any linked workspace, the licence, the write budget) is proven by the integration suites;
// here it only grants or refuses.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));

// The upsert runs against the database in `bulk-operations.*.integration.test.ts`; here it is a seam. The
// rows-only rule stays the real one unless a test overrides it.
vi.mock("@/modules/ee/contacts/lib/directory-contact-bulk-upsert", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/ee/contacts/lib/directory-contact-bulk-upsert")>();
  return {
    ...actual,
    findBulkContactRowsRefusal: vi.fn(actual.findBulkContactRowsRefusal),
    upsertDirectoryContactsBulk: vi.fn(),
  };
});

const actualFindRefusal = (
  await vi.importActual<typeof import("@/modules/ee/contacts/lib/directory-contact-bulk-upsert")>(
    "@/modules/ee/contacts/lib/directory-contact-bulk-upsert"
  )
).findBulkContactRowsRefusal;

const contactDirectoryId = "clcd0000000000000000000001";
const organizationId = "clorg000000000000000000001";
const workspaceId = "clws0000000000000000000001";
const requestId = "req_1";
const instance = "/api/v3/contact-directories/x/contacts/bulk";

const access = (): TV3ContactDirectoryContents => ({
  contactDirectoryId,
  organizationId,
  matchingKey: "email",
  workspaceIds: [workspaceId, "clws0000000000000000000002"],
});

const newAuditLog = (): TV3AuditLog => ({
  action: "bulkCreated",
  targetType: "contactDirectory",
  userId: "unknown",
  userType: "api",
  targetId: "unknown",
  organizationId: "unknown",
  status: "failure",
  apiUrl: `http://localhost${instance}`,
});

type TRowAttributes = TV3BulkUpsertContactsBody["contacts"][number]["attributes"];

const noChanges = { created: [], updated: [], createdKeys: [] };

const upsert = (contacts: TRowAttributes[], auditLog?: TV3AuditLog) =>
  bulkUpsertV3Contacts({
    contactDirectoryId,
    body: { contacts: contacts.map((attributes) => ({ attributes })) },
    authentication: null,
    requestId,
    instance,
    ...(auditLog ? { auditLog } : {}),
  });

describe("bulkUpsertV3Contacts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(findBulkContactRowsRefusal).mockImplementation(actualFindRefusal);
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(access());
  });

  test("upserts the rows as text and reports each row", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: true,
      rows: [
        { status: "created", contactId: "clct0000000000000000000001" },
        { status: "updated", contactId: "clct0000000000000000000002" },
        { status: "failed", reason: "value_taken", key: "userId" },
      ],
      audit: noChanges,
    });

    const response = await upsert([
      { email: "ada@example.com", seats: 12 },
      { email: "grace@example.com" },
      { email: "alan@example.com", userId: "u1" },
    ]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        summary: { created: 1, updated: 1, failed: 1 },
        rows: [
          { index: 0, status: "created", contactId: "clct0000000000000000000001" },
          { index: 1, status: "updated", contactId: "clct0000000000000000000002" },
          {
            index: 2,
            status: "failed",
            error: {
              code: "contact_attribute_value_taken",
              detail: "Another contact in this contact directory already has this userId.",
              attribute: "userId",
            },
          },
        ],
      },
    });
    expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
      null,
      contactDirectoryId,
      "write",
      requestId,
      instance
    );
    expect(upsertDirectoryContactsBulk).toHaveBeenCalledWith({
      directory: { id: contactDirectoryId, matchingKey: "email" },
      workspaceId,
      rows: [
        {
          attributes: [
            { attributeKey: { key: "email" }, value: "ada@example.com" },
            { attributeKey: { key: "seats" }, value: "12" },
          ],
        },
        { attributes: [{ attributeKey: { key: "email" }, value: "grace@example.com" }] },
        {
          attributes: [
            { attributeKey: { key: "email" }, value: "alan@example.com" },
            { attributeKey: { key: "userId" }, value: "u1" },
          ],
        },
      ],
      maxAttributeKeys: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT,
    });
  });

  test("audits the contacts before and after: the values each changed, created and the new keys", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: true,
      rows: [
        { status: "created", contactId: "clct0000000000000000000001" },
        { status: "updated", contactId: "clct0000000000000000000002" },
        { status: "updated", contactId: "clct0000000000000000000003" },
        { status: "failed", reason: "value_taken", key: "userId" },
      ],
      audit: {
        created: [
          { contactId: "clct0000000000000000000001", values: { email: "ada@example.com", tier: "gold" } },
        ],
        updated: [
          {
            contactId: "clct0000000000000000000002",
            changes: [
              { key: "plan", from: "free", to: "pro" },
              { key: "seats", from: null, to: "5" },
            ],
          },
        ],
        createdKeys: ["tier"],
      },
    });
    const auditLog = newAuditLog();

    await upsert(
      [
        { email: "ada@example.com", tier: "gold" },
        { email: "grace@example.com", plan: "pro", seats: 5 },
        { email: "alan@example.com" },
        { email: "joan@example.com", userId: "u1" },
      ],
      auditLog
    );

    expect(auditLog).toMatchObject({
      organizationId,
      targetId: contactDirectoryId,
      oldObject: {
        contactDirectoryId,
        contacts: { clct0000000000000000000002: { plan: "free", seats: null } },
      },
      newObject: {
        contactDirectoryId,
        createdContactIds: ["clct0000000000000000000001"],
        updatedContactIds: ["clct0000000000000000000002", "clct0000000000000000000003"],
        failedRows: [3],
        createdAttributeKeys: ["tier"],
        contacts: {
          clct0000000000000000000001: { email: "ada@example.com", tier: "gold" },
          clct0000000000000000000002: { plan: "pro", seats: "5" },
        },
      },
    });
  });

  test("runs without an audit log", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: true,
      rows: [{ status: "created", contactId: "clct0000000000000000000001" }],
      audit: noChanges,
    });

    const response = await upsert([{ email: "ada@example.com" }]);

    expect(response.status).toBe(200);
    expect((await response.json()).data.summary).toEqual({ created: 1, updated: 0, failed: 0 });
  });

  test("answers the gate's refusal and writes nothing", async () => {
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(
      problemForbidden(requestId, undefined, instance)
    );

    const response = await upsert([{ email: "ada@example.com" }]);

    expect(response.status).toBe(403);
    expect(upsertDirectoryContactsBulk).not.toHaveBeenCalled();
  });

  test("more rows than the cap answers 422 limit_exceeded", async () => {
    const rows = Array.from({ length: V3_CONTACTS_BULK_MAX_ROWS + 1 }, (_, i) => ({
      email: `u${i}@example.com`,
    }));

    const response = await upsert(rows);

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts", code: "limit_exceeded" }),
    ]);
    expect(upsertDirectoryContactsBulk).not.toHaveBeenCalled();
  });

  test("names every row with a missing or invalid matching key", async () => {
    const response = await upsert([
      { email: "ada@example.com" },
      { seats: 3 },
      { email: "" },
      { email: "not-an-email" },
    ]);

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.1.attributes.email", code: "missing_required_field" }),
      expect.objectContaining({ name: "contacts.2.attributes.email", code: "missing_required_field" }),
      { name: "contacts.3.attributes.email", reason: "Invalid email format" },
    ]);
    expect(upsertDirectoryContactsBulk).not.toHaveBeenCalled();
  });

  test("a matching key repeated across rows answers 422 duplicate_identifier on the later rows", async () => {
    const response = await upsert([
      { email: "ada@example.com" },
      { email: "grace@example.com" },
      { email: "ada@example.com" },
    ]);

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.2.attributes.email", code: "duplicate_identifier" }),
    ]);
    expect(upsertDirectoryContactsBulk).not.toHaveBeenCalled();
  });

  test("the shared rule's missing-identity refusal is answered missing_required_field", async () => {
    vi.mocked(findBulkContactRowsRefusal).mockReturnValue({
      reason: "identity_required",
      key: "email",
      indices: [0],
    });

    const response = await upsert([{ email: "ada@example.com" }]);

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.0.attributes.email", code: "missing_required_field" }),
    ]);
  });

  test.each<[string, TBulkContactRefusal, unknown[]]>([
    [
      "invalid_new_keys",
      { reason: "invalid_new_keys", keys: ["Bad Key"] },
      [
        expect.objectContaining({
          name: "contacts.1.attributes.Bad Key",
          reason: expect.stringContaining('"Bad Key"'),
        }),
      ],
    ],
    [
      "reserved_keys",
      { reason: "reserved_keys", keys: ["Bad Key"] },
      [
        expect.objectContaining({
          name: "contacts.1.attributes.Bad Key",
          reason: expect.stringContaining("Reserved"),
        }),
      ],
    ],
    [
      "too_many_keys",
      { reason: "too_many_keys", newKeys: 3, max: 150 },
      [
        expect.objectContaining({
          name: "contacts",
          code: "limit_exceeded",
          reason: expect.stringContaining("150"),
        }),
      ],
    ],
    [
      "invalid_values",
      {
        reason: "invalid_values",
        issues: [
          { key: "seats", dataType: "number", values: [{ index: 0, value: "x" }] },
          { key: "since", dataType: "date", values: [{ index: 1, value: "y" }] },
        ],
      },
      [
        expect.objectContaining({
          name: "contacts.0.attributes.seats",
          reason: expect.stringContaining("numbers"),
        }),
        expect.objectContaining({
          name: "contacts.1.attributes.since",
          reason: expect.stringContaining("ISO 8601"),
        }),
      ],
    ],
  ])("a %s refusal of the batch answers 422 naming the rows", async (_name, refusal, params) => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: false,
      refusal,
    });
    const auditLog = newAuditLog();

    const response = await upsert(
      [{ email: "ada@example.com" }, { email: "grace@example.com", "Bad Key": "v" }],
      auditLog
    );

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual(params);
    expect(auditLog.newObject).toBeUndefined();
  });

  test("a refusal of the batch it has no answer for answers 500", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: false,
      refusal: { reason: "bogus" },
    } as unknown as Awaited<ReturnType<typeof upsertDirectoryContactsBulk>>);

    expect((await upsert([{ email: "ada@example.com" }])).status).toBe(500);
  });

  test("a refused key no row names points at the first row", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockResolvedValue({
      ok: false,
      refusal: { reason: "invalid_new_keys", keys: ["ghost"] },
    });

    const response = await upsert([{ email: "ada@example.com" }]);

    expect((await readJson(response)).invalid_params?.[0].name).toBe("contacts.0.attributes.ghost");
  });

  test("the workspace leaving the directory meanwhile answers the uniform 403", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockRejectedValue(new ContactDirectoryMissingError());

    const response = await upsert([{ email: "ada@example.com" }]);

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("an unexpected write error is mapped to 500", async () => {
    vi.mocked(upsertDirectoryContactsBulk).mockRejectedValue(new DatabaseError("boom"));

    const response = await upsert([{ email: "ada@example.com" }]);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("boom");
  });
});
