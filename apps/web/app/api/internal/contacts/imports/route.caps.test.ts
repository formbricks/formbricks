import { body, mocks, post, problem } from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import {
  CSV_IMPORT_MAX_BODY_BYTES,
  CSV_IMPORT_MAX_COLUMNS,
  CSV_IMPORT_MAX_KEY_LENGTH,
  CSV_IMPORT_MAX_RECORDS,
  CSV_IMPORT_MAX_VALUE_LENGTH,
} from "@/modules/ee/contacts/lib/csv-import-limits";
import { PUT as updateAttributes } from "../[contactId]/attributes/route";

const CONTACT_URL = "http://localhost/api/internal/contacts/clcontact1111111111111111";

const records = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ email: `user${i}@example.com` }));

describe("POST /api/internal/contacts/imports: caps, at and just past each", () => {
  /** A record of `count` columns, the email among them. */
  const recordWithColumns = (count: number) => ({
    email: "ada@example.com",
    ...Object.fromEntries(Array.from({ length: count - 1 }, (_, i) => [`column_${i}`, "x"])),
  });
  /** An attribute map of `count` entries with distinct values. */
  const mapOfEntries = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`column_${i}`, `attribute_${i}`]));

  const expectAccepted = async (payload: unknown) => {
    const response = await post(payload);
    expect(response.status).toBe(200);
  };
  const expectRefused = async (payload: unknown, name: string, reason: string, status = 400) => {
    const response = await post(payload);
    expect(response.status).toBe(status);
    expect((await problem(response)).invalid_params).toEqual([expect.objectContaining({ name, reason })]);
  };

  test(`records: takes ${CSV_IMPORT_MAX_RECORDS}, past the default budget, and refuses one more`, async () => {
    await expectAccepted(body({ csvData: records(CSV_IMPORT_MAX_RECORDS) }));
    expect(mocks.createContactsFromCSV.mock.calls[0][0]).toHaveLength(CSV_IMPORT_MAX_RECORDS);

    await expectRefused(
      body({ csvData: records(CSV_IMPORT_MAX_RECORDS + 1) }),
      "csvData",
      `Too big: expected array to have <=${CSV_IMPORT_MAX_RECORDS} items`
    );
    expect(mocks.createContactsFromCSV).toHaveBeenCalledTimes(1);
  });

  test("the lifted array budget is this route's only: another contacts route keeps the default", async () => {
    const response = await updateAttributes(
      new NextRequest(`${CONTACT_URL}/attributes?workspaceId=clwork1111111111111111111`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
        body: JSON.stringify({
          attributes: {},
          padding: records(V3_REQUEST_ARRAY_MAX_ITEMS + 1),
        }),
      }),
      { params: Promise.resolve({ contactId: "clcontact1111111111111111" }) }
    );

    expect(response.status).toBe(400);
    expect((await problem(response)).invalid_params).toEqual([
      { name: "padding", reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items` },
    ]);
  });

  test(`columns per record: takes ${CSV_IMPORT_MAX_COLUMNS} and refuses one more`, async () => {
    await expectAccepted(body({ csvData: [recordWithColumns(CSV_IMPORT_MAX_COLUMNS)], attributeMap: {} }));
    await expectRefused(
      body({ csvData: [recordWithColumns(CSV_IMPORT_MAX_COLUMNS + 1)], attributeMap: {} }),
      "csvData.0",
      `A record may have at most ${CSV_IMPORT_MAX_COLUMNS} entries (record 1)`
    );
  });

  test(`column names: take ${CSV_IMPORT_MAX_KEY_LENGTH} characters and refuse one more`, async () => {
    const withKey = (length: number) => [{ email: "ada@example.com", ["k".repeat(length)]: "x" }];
    await expectAccepted(body({ csvData: withKey(CSV_IMPORT_MAX_KEY_LENGTH), attributeMap: {} }));
    await expectRefused(
      body({ csvData: withKey(CSV_IMPORT_MAX_KEY_LENGTH + 1), attributeMap: {} }),
      "csvData.0",
      `A column name must be at most ${CSV_IMPORT_MAX_KEY_LENGTH} characters (record 1)`
    );
  });

  test(`values: take ${CSV_IMPORT_MAX_VALUE_LENGTH} characters and refuse one more`, async () => {
    const withValue = (length: number) => [{ email: "ada@example.com", note: "v".repeat(length) }];
    await expectAccepted(body({ csvData: withValue(CSV_IMPORT_MAX_VALUE_LENGTH), attributeMap: {} }));
    await expectRefused(
      body({ csvData: withValue(CSV_IMPORT_MAX_VALUE_LENGTH + 1), attributeMap: {} }),
      "csvData.0",
      `A value must be at most ${CSV_IMPORT_MAX_VALUE_LENGTH} characters (record 1)`
    );
  });

  test.each([
    [
      "a value",
      [{ email: "ada@example.com", note: "a\u0000b" }],
      "A value must not contain NUL characters (record 1)",
    ],
    [
      "a column name",
      [{ email: "ada@example.com", "no\u0000te": "x" }],
      "A column name must not contain NUL characters (record 1)",
    ],
  ])("refuses NUL in %s", async (_label, csvData, reason) => {
    await expectRefused(body({ csvData, attributeMap: {} }), "csvData.0", reason);
  });

  test(`attribute map entries: takes ${CSV_IMPORT_MAX_COLUMNS} and refuses one more`, async () => {
    await expectAccepted(body({ attributeMap: mapOfEntries(CSV_IMPORT_MAX_COLUMNS) }));
    await expectRefused(
      body({ attributeMap: mapOfEntries(CSV_IMPORT_MAX_COLUMNS + 1) }),
      "attributeMap",
      `The attribute map may have at most ${CSV_IMPORT_MAX_COLUMNS} entries`
    );
  });

  test(`attribute map keys and values: take ${CSV_IMPORT_MAX_KEY_LENGTH} characters and refuse one more`, async () => {
    const at = "a".repeat(CSV_IMPORT_MAX_KEY_LENGTH);
    const past = "a".repeat(CSV_IMPORT_MAX_KEY_LENGTH + 1);

    await expectAccepted(body({ attributeMap: { [at]: at } }));
    await expectRefused(
      body({ attributeMap: { [past]: "plan" } }),
      "attributeMap",
      `A column name must be at most ${CSV_IMPORT_MAX_KEY_LENGTH} characters`
    );
    await expectRefused(
      body({ attributeMap: { plan: past } }),
      "attributeMap",
      `A mapped attribute must be at most ${CSV_IMPORT_MAX_KEY_LENGTH} characters`
    );
    await expectRefused(
      body({ attributeMap: { plan: "pl\u0000an" } }),
      "attributeMap",
      "A mapped attribute must not contain NUL characters"
    );
  });

  test(`body: takes ${CSV_IMPORT_MAX_BODY_BYTES} bytes and answers 413 to one more`, async () => {
    /** A valid import body of exactly `bytes` bytes: full-length notes, the remainder padding one email. */
    const bodyOfBytes = (bytes: number) => {
      const payload = body({ csvData: [], attributeMap: {} });
      const size = () => Buffer.byteLength(JSON.stringify(payload));
      const fullRecord = (i: number) => ({
        email: `u${i}@example.com`,
        note: "n".repeat(CSV_IMPORT_MAX_VALUE_LENGTH),
      });
      while (size() + Buffer.byteLength(JSON.stringify(fullRecord(payload.csvData.length))) + 1 <= bytes) {
        payload.csvData.push(fullRecord(payload.csvData.length));
      }
      // What is left is less than a full record: a shorter one takes it, or, if even an empty-noted record
      // is too long, the first email does.
      const last = { email: `u${payload.csvData.length}@example.com`, note: "" };
      const lastSize = Buffer.byteLength(JSON.stringify(last)) + 1;
      if (size() + lastSize <= bytes) {
        last.note = "n".repeat(bytes - size() - lastSize);
        payload.csvData.push(last);
      }
      const first = payload.csvData[0];
      first.email = `${"p".repeat(bytes - size())}${first.email}`;
      const text = JSON.stringify(payload);
      expect(Buffer.byteLength(text)).toBe(bytes);
      return text;
    };

    await expectAccepted(bodyOfBytes(CSV_IMPORT_MAX_BODY_BYTES));

    const response = await post(bodyOfBytes(CSV_IMPORT_MAX_BODY_BYTES + 1));
    expect(response.status).toBe(413);
    expect(mocks.createContactsFromCSV).toHaveBeenCalledTimes(1);
  });
});
