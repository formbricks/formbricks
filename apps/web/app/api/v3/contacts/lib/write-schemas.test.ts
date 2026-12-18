import { describe, expect, test } from "vitest";
import type { z } from "zod";
import { EXPECTED_UNENFORCED, unenforcedKey } from "@formbricks/api-v3-schemas/testing";
import {
  V3_CONTACTS_BULK_MAX_ROWS,
  V3_CONTACT_MAX_ATTRIBUTES,
  V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH,
  V3_CONTACT_MAX_ATTRIBUTE_VALUE_LENGTH,
} from "./limits";
import {
  ZV3BulkUpsertContactsBody,
  ZV3ContactIdParams,
  ZV3CreateContactBody,
  ZV3PatchContactBody,
} from "./write-schemas";

const issuePaths = (schema: z.ZodType, input: unknown): PropertyKey[][] => {
  const parsed = schema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path);
};

const attributesOf = (count: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`key${index}`, "value"]));

describe("attribute caps the generated schemas cannot carry", () => {
  /** Every `maxProperties` pin this module owns gets a counterexample: one attribute over the cap. */
  const CASES: Record<string, { schema: z.ZodType; input: unknown; at?: PropertyKey[] }> = {
    "BulkUpsertContactsRequest $.contacts[].attributes maxProperties": {
      schema: ZV3BulkUpsertContactsBody,
      input: {
        contacts: [
          { attributes: { email: "a@example.com" } },
          { attributes: attributesOf(V3_CONTACT_MAX_ATTRIBUTES + 1) },
        ],
      },
      at: ["contacts", 1, "attributes"],
    },
    "ContactAttributesInput $ maxProperties": {
      schema: ZV3CreateContactBody,
      input: { attributes: attributesOf(V3_CONTACT_MAX_ATTRIBUTES + 1) },
    },
    "CreateContactRequest $.attributes maxProperties": {
      schema: ZV3CreateContactBody,
      input: { attributes: { email: "a@example.com", ...attributesOf(V3_CONTACT_MAX_ATTRIBUTES) } },
    },
    "PatchContactAttributesInput $ maxProperties": {
      schema: ZV3PatchContactBody,
      input: { attributes: { ...attributesOf(V3_CONTACT_MAX_ATTRIBUTES), extra: null } },
    },
    "PatchContactRequest $.attributes maxProperties": {
      schema: ZV3PatchContactBody,
      input: { attributes: attributesOf(V3_CONTACT_MAX_ATTRIBUTES + 1) },
    },
  };

  const pins = EXPECTED_UNENFORCED.filter(
    (pin) => pin.enforcedBy === "apps/web/app/api/v3/contacts/lib/write-schemas.ts"
  );

  test("every pin this module enforces has a counterexample, and no counterexample is stale", () => {
    expect(Object.keys(CASES).sort()).toEqual(pins.map(unenforcedKey).sort());
  });

  test("the pinned bound is the module's limit", () => {
    expect(new Set(pins.map((pin) => pin.specValue))).toEqual(new Set([V3_CONTACT_MAX_ATTRIBUTES]));
  });

  test.each(Object.entries(CASES))("%s is refused at attributes", (_key, { schema, input, at }) => {
    expect(issuePaths(schema, input)).toContainEqual(at ?? ["attributes"]);
  });

  test("exactly the cap is accepted", () => {
    const attributes = attributesOf(V3_CONTACT_MAX_ATTRIBUTES);
    expect(ZV3CreateContactBody.safeParse({ attributes }).success).toBe(true);
    expect(ZV3PatchContactBody.safeParse({ attributes }).success).toBe(true);
  });
});

describe.each([
  ["create", ZV3CreateContactBody],
  ["patch", ZV3PatchContactBody],
] as const)("the %s body", (_name, schema) => {
  test("accepts strings and numbers", () => {
    expect(schema.safeParse({ attributes: { email: "a@example.com", age: 42, score: 1.5 } }).success).toBe(
      true
    );
  });

  test("refuses unknown top-level keys", () => {
    expect(schema.safeParse({ attributes: {}, extra: true }).success).toBe(false);
  });

  test("refuses booleans, objects and arrays as values", () => {
    for (const value of [true, { nested: 1 }, ["a"]]) {
      expect(schema.safeParse({ attributes: { key: value } }).success).toBe(false);
    }
  });

  test("a key of the maximum length is accepted, one longer and an empty one refused", () => {
    const longest = "k".repeat(V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH);
    const tooLong = `${longest}k`;
    expect(schema.safeParse({ attributes: { [longest]: "v" } }).success).toBe(true);
    expect(issuePaths(schema, { attributes: { [tooLong]: "v" } })).toContainEqual(["attributes", tooLong]);
    expect(issuePaths(schema, { attributes: { "": "v" } })).toContainEqual(["attributes", ""]);
  });

  test("a value of the maximum length is accepted, one longer refused", () => {
    const longest = "v".repeat(V3_CONTACT_MAX_ATTRIBUTE_VALUE_LENGTH);
    expect(schema.safeParse({ attributes: { key: longest } }).success).toBe(true);
    expect(schema.safeParse({ attributes: { key: `${longest}v` } }).success).toBe(false);
  });

  test("refuses a NULL byte in a key or a value, at that attribute", () => {
    expect(issuePaths(schema, { attributes: { key: "a\u0000b" } })).toContainEqual(["attributes", "key"]);
    expect(issuePaths(schema, { attributes: { "k\u0000": "v" } })).toContainEqual(["attributes", "k\u0000"]);
  });
});

// ENG-1744: an identity over 500 characters is refused (400), never truncated. A longer custom value is
// let through to the write, which stores it cut to 500 characters.
describe("attribute value length (ENG-1744)", () => {
  const overlong = "x".repeat(501);

  test.each([
    ["create", ZV3CreateContactBody, { attributes: { userId: overlong } }, ["attributes", "userId"]],
    ["patch", ZV3PatchContactBody, { attributes: { email: overlong } }, ["attributes", "email"]],
  ])("refuses an overlong identity in a %s, at that attribute", (_, schema, input, at) => {
    const parsed = (schema as z.ZodType).safeParse(input);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(
      expect.objectContaining({ path: at, message: `${String(at.at(-1))} must be at most 500 characters` })
    );
  });

  test("defers bulk identity length until the directory match is known", () => {
    const contacts = [{ attributes: { userId: overlong, plan: "paid" } }];
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts }).success).toBe(true);
  });

  test("accepts an identity of 500 characters and a custom value over 500", () => {
    expect(
      ZV3CreateContactBody.safeParse({ attributes: { userId: "u".repeat(500), plan: "p".repeat(9000) } })
        .success
    ).toBe(true);
  });
});

describe("ZV3CreateContactBody", () => {
  test("refuses null, which only a patch uses to remove a value", () => {
    expect(ZV3CreateContactBody.safeParse({ attributes: { email: null } }).success).toBe(false);
  });

  test("refuses a missing attributes object", () => {
    expect(ZV3CreateContactBody.safeParse({}).success).toBe(false);
  });
});

describe("ZV3PatchContactBody", () => {
  test("takes null to remove a value", () => {
    expect(ZV3PatchContactBody.safeParse({ attributes: { firstName: null } }).success).toBe(true);
  });

  test("takes an offset date-time as expectedUpdatedAt and refuses anything else", () => {
    expect(
      ZV3PatchContactBody.safeParse({ attributes: {}, expectedUpdatedAt: "2026-12-03T10:00:00.000Z" }).success
    ).toBe(true);
    expect(ZV3PatchContactBody.safeParse({ attributes: {}, expectedUpdatedAt: "yesterday" }).success).toBe(
      false
    );
  });
});

describe("ZV3BulkUpsertContactsBody", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      attributes: { email: `p${index}@example.com`, seats: 1 },
    }));

  test("takes rows of strings and numbers", () => {
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts: rows(2) }).success).toBe(true);
  });

  test("refuses an empty batch, unknown keys at every level, and null values", () => {
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts: [] }).success).toBe(false);
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts: rows(1), extra: 1 }).success).toBe(false);
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts: [{ attributes: {}, extra: 1 }] }).success).toBe(
      false
    );
    expect(ZV3BulkUpsertContactsBody.safeParse({ contacts: [{ attributes: { a: null } }] }).success).toBe(
      false
    );
  });

  test("leaves the row cap to the operation, which answers it 422", () => {
    expect(
      ZV3BulkUpsertContactsBody.safeParse({ contacts: rows(V3_CONTACTS_BULK_MAX_ROWS + 1) }).success
    ).toBe(true);
  });

  test("refuses a NULL byte and an over-long key at that row's attribute", () => {
    const tooLong = "k".repeat(V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH + 1);
    expect(
      issuePaths(ZV3BulkUpsertContactsBody, {
        contacts: [{ attributes: { email: "a@example.com" } }, { attributes: { key: "a\u0000b" } }],
      })
    ).toContainEqual(["contacts", 1, "attributes", "key"]);
    expect(
      issuePaths(ZV3BulkUpsertContactsBody, { contacts: [{ attributes: { [tooLong]: "v" } }] })
    ).toContainEqual(["contacts", 0, "attributes", tooLong]);
  });
});

describe("ZV3ContactIdParams", () => {
  test("refuses unknown path parameters", () => {
    expect(
      ZV3ContactIdParams.safeParse({
        contactDirectoryId: "clseeddirectory000000000",
        contactId: "clseedcontact00000000000",
        extra: "x",
      }).success
    ).toBe(false);
  });
});
