import { describe, expect, test } from "vitest";
import { createSchema } from "zod-openapi";
import { ZGetResponsesFilter, ZResponseOutput } from "./responses";

describe("ZGetResponsesFilter", () => {
  test("defaults to a capped count", () => {
    expect(ZGetResponsesFilter.parse({}).precision).toBe("capped");
  });

  // `contactId=` parses to "", which the query builder ignores, so it must not count as an anchor.
  test.each([{}, { contactId: "" }])("refuses an exact count that is not anchored (%o)", (anchor) => {
    const result = ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["precision"],
        message: "precision=exact requires surveyId or contactId",
      }),
    ]);
  });

  test.each([{ surveyId: "clbk1234567890123456789013" }, { contactId: "contact123" }])(
    "accepts an exact count anchored by %o",
    (anchor) => {
      expect(ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor }).success).toBe(true);
    }
  );
});

describe("ZResponseOutput", () => {
  // A row as the survey renderer stores it: a non-cuid2 ending and meta keys beyond the write schema.
  const storedResponse = {
    endingId: "ending-legacy-1",
    meta: {
      source: "link",
      choiceIds: { q1: ["choice-a", null] },
      latitude: 52.5,
      longitude: 13.4,
      utmSource: "newsletter",
      openedByCreativeId: "creative-1",
    },
  };

  test("documents meta as open, since reads return the stored column as it is", () => {
    const { schema } = createSchema(ZResponseOutput, { io: "output" });
    const meta = (schema as { properties: Record<string, { additionalProperties?: unknown }> }).properties
      .meta;
    expect(meta.additionalProperties).not.toBe(false);
  });

  test("accepts what the API returns for a stored response", () => {
    expect(ZResponseOutput.partial().safeParse(storedResponse).success).toBe(true);
  });

  test("documents the stored endingId and meta shape", () => {
    const { schema } = createSchema(ZResponseOutput, { io: "output" });
    type TProperty = { type?: string | string[]; pattern?: string; properties?: Record<string, TProperty> };
    const { properties } = schema as { properties: Record<string, TProperty> };
    expect(properties.endingId).toMatchObject({ type: ["string", "null"] });
    expect(properties.endingId).not.toHaveProperty("pattern");
    expect(Object.keys(properties.meta.properties ?? {})).toEqual(
      expect.arrayContaining(Object.keys(storedResponse.meta))
    );
  });
});
