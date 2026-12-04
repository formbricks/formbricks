import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  bulk,
  contactsWithEmail,
  context,
  keyAuth,
  layout,
  resultOf,
  seed,
  uniqueEmail,
} from "@/app/api/v3/contacts/lib/__fixtures__/bulk-operations-integration";
import { createV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { ZV3CreateContactBody } from "@/app/api/v3/contacts/lib/write-schemas";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/** Who may bulk upsert contacts (ENG-7746), bulk upserts racing other writes, and the bulk audit. */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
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
    await resultOf(await bulk(sessionOf(layout.owner), layout.directoryD, [{ email: uniqueEmail() }]));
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
});

describe("the audit", () => {
  test("records the directory and the contacts created and updated, never their values", async () => {
    const existing = uniqueEmail();
    const [{ contactId: updatedId }] = (
      await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: existing }]))
    ).rows;
    const auditLog = {} as TV3AuditLog;

    const result = await resultOf(
      await bulk(
        keyAuth("writeA"),
        layout.directoryD,
        [{ email: uniqueEmail() }, { email: existing, plan: "secret-plan" }],
        auditLog
      )
    );

    expect(auditLog).toMatchObject({
      targetId: layout.directoryD,
      newObject: {
        contactDirectoryId: layout.directoryD,
        createdContactIds: [result.rows[0].contactId],
        updatedContactIds: [updatedId],
        failedRows: [],
      },
    });
    expect(auditLog.organizationId).toBeTruthy();
    expect(JSON.stringify(auditLog)).not.toContain("secret-plan");
  });
});
