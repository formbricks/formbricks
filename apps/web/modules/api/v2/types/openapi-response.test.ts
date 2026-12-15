import { describe, expect, test } from "vitest";
import { z } from "zod";
import { responseSchema } from "./openapi-response";

describe("responseSchema", () => {
  test("wraps a resource in the data envelope and accepts optional meta", () => {
    const schema = responseSchema(z.object({ id: z.string() }));

    expect(schema.parse({ data: { id: "team-1" } })).toEqual({ data: { id: "team-1" } });
    expect(schema.parse({ data: { id: "team-1" }, meta: { total: 1 } })).toEqual({
      data: { id: "team-1" },
      meta: { total: 1 },
    });
  });

  test("rejects a bare resource without the data envelope", () => {
    const schema = responseSchema(z.object({ id: z.string() }));

    expect(schema.safeParse({ id: "team-1" }).success).toBe(false);
  });
});
