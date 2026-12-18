import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  bulk,
  contactsWithEmail,
  context,
  insertContact,
  keyAuth,
  layout,
  resultOf,
  seed,
  uniqueEmail,
  waitForWaitersOn,
} from "@/app/api/v3/contacts/lib/__fixtures__/bulk-operations-integration";
import { createV3Contact, patchV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { ZV3CreateContactBody, ZV3PatchContactBody } from "@/app/api/v3/contacts/lib/write-schemas";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { lockUniqueValues } from "@/modules/ee/contacts/lib/directory-contact-writes";

/** Who may bulk upsert contacts (ENG-7746), bulk upserts racing other writes, and the bulk audit. */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who may bulk upsert", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s upserts", async (_label, key) => {
    const result = await resultOf(await bulk(keyAuth(key), layout.directoryD, [{ email: uniqueEmail() }]));
    expect(result.summary).toEqual({ created: 1, updated: 0, failed: 0 });
  });

  test("an Owner session upserts", async () => {
    const result = await resultOf(
      await bulk(sessionOf(layout.owner), layout.directoryD, [{ email: uniqueEmail() }])
    );
    expect(result.summary).toEqual({ created: 1, updated: 0, failed: 0 });
  });

  test.each([
    ["a read-only API key", "readA"],
    ["an API key on another directory's workspace", "writeC"],
  ] as const)("%s gets 403 and nothing is written", async (_label, key) => {
    const email = uniqueEmail();
    expect(await outcomeOf(await bulk(keyAuth(key), layout.directoryD, [{ email }]))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
  });

  test("without Contacts on the plan, a writer gets 403 and nothing is written", async () => {
    entitlement.contacts = false;
    const email = uniqueEmail();
    expect((await bulk(keyAuth("writeA"), layout.directoryD, [{ email }])).status).toBe(403);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
  });
});

describe("concurrency", () => {
  test("a bulk upsert and a create racing for one email leave one contact with it", async () => {
    const email = uniqueEmail();
    const [bulkResponse, createResponse] = await Promise.all([
      bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "bulk" }]),
      createV3Contact({
        contactDirectoryId: layout.directoryD,
        body: ZV3CreateContactBody.parse({ attributes: { email } }),
        ...context(keyAuth("writeB")),
      }),
    ]);

    const { rows } = await resultOf(bulkResponse);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(1);
    // Either the create went first (the bulk row updates it) or the bulk did (the create is a 409).
    expect([`${rows[0].status}/${createResponse.status}`]).toContainEqual(
      expect.stringMatching(/^(updated\/201|created\/409)$/)
    );
  });

  test("two bulk upserts racing over the same emails leave one contact per email", async () => {
    const emails = [uniqueEmail(), uniqueEmail(), uniqueEmail()];
    const responses = await Promise.all([
      bulk(
        keyAuth("writeA"),
        layout.directoryD,
        emails.map((email) => ({ email, plan: "a" }))
      ),
      bulk(
        keyAuth("writeB"),
        layout.directoryD,
        [...emails].reverse().map((email) => ({ email, plan: "b" }))
      ),
    ]);

    for (const response of responses) await resultOf(response);
    for (const email of emails) expect(await contactsWithEmail(layout.directoryD, email)).toBe(1);
  });

  test("a bulk upsert and an update of a contact created meanwhile both finish, without a deadlock", async () => {
    const email = uniqueEmail();
    let contactId = "";
    let bulkResponse: Promise<Response> | undefined;
    let patchResponse: Promise<Response> | undefined;

    // A write holding the email's value lock queues the bulk upsert behind it; the contact is created
    // meanwhile, and its update queues too. Taking a contact's row before the value locks, either write
    // would hold what the other waits for once the lock is released.
    await prisma.$transaction(
      async (tx) => {
        await lockUniqueValues(tx, layout.directoryD, [["email", email]]);
        bulkResponse = bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "bulk" }]);
        await waitForBlockOn(tx);
        ({ id: contactId } = await insertContact(
          layout.directoryD,
          layout.workspaceA,
          { email },
          new Date()
        ));
        patchResponse = patchV3Contact({
          contactDirectoryId: layout.directoryD,
          contactId,
          body: ZV3PatchContactBody.parse({ attributes: { email, plan: "single" } }),
          ...context(keyAuth("writeB")),
        });
        await waitForWaitersOn(tx, 2);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const { rows } = await resultOf(await bulkResponse!);
    expect(rows[0]).toMatchObject({ status: "updated", contactId });
    expect((await patchResponse!).status).toBe(200);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(1);
  });
});

describe("the audit", () => {
  test("records before and after: changed values old and new, created contacts' values, new keys", async () => {
    const existing = uniqueEmail();
    const [{ contactId: updatedId }] = (
      await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: existing, plan: "free" }]))
    ).rows;
    const created = uniqueEmail();
    const auditLog = {} as TV3AuditLog;

    const result = await resultOf(
      await bulk(
        keyAuth("writeA"),
        layout.directoryD,
        [
          { email: created, plan: "trial", audit_region: "eu" },
          { email: existing, plan: "pro", seats: 5 },
        ],
        auditLog
      )
    );
    const createdId = result.rows[0].contactId!;

    expect(auditLog).toMatchObject({
      targetId: layout.directoryD,
      oldObject: {
        contactDirectoryId: layout.directoryD,
        contacts: { [updatedId!]: { plan: "free", seats: null } },
      },
      newObject: {
        contactDirectoryId: layout.directoryD,
        createdContactIds: [createdId],
        updatedContactIds: [updatedId],
        failedRows: [],
        createdAttributeKeys: ["audit_region"],
        contacts: {
          [createdId]: { email: created, plan: "trial", audit_region: "eu" },
          [updatedId!]: { plan: "pro", seats: "5" },
        },
      },
    });
    expect(auditLog.organizationId).toBeTruthy();
  });
});
