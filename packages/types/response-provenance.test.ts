import { describe, expect, test } from "vitest";
import { ZClientResponseInput, ZClientResponseUpdateInput, ZResponseMeta } from "./responses";

const input = { finished: false, data: {} };
const createInput = {
  ...input,
  workspaceId: "clx0000000000000000000w1",
  surveyId: "clx0000000000000000000s2",
};

describe("collected identity at client response write boundaries", () => {
  test("accepts unknown slots beside authoritative identities without changing answer values", () => {
    const data = { color: ["Old label", "Blue"] };
    const choiceIds = { color: [null, "other"] };
    expect(ZClientResponseUpdateInput.parse({ ...input, data, choiceIds })).toMatchObject({
      data,
      choiceIds,
    });
    expect(ZClientResponseInput.parse({ ...createInput, data, choiceIds })).toMatchObject({
      data,
      choiceIds,
    });
  });

  test.each([
    [
      "answer count",
      Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`q${i}`, []])),
      Object.fromEntries(Array.from({ length: 2_001 }, (_, i) => [`q${i}`, []])),
    ],
    ["slots per answer", { q: Array(1_000).fill(null) }, { q: Array(1_001).fill(null) }],
    [
      "aggregate slots",
      Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`q${i}`, Array(999).fill(null)])),
      Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`q${i}`, Array(1_000).fill(null)])),
    ],
    ["identity length", { q: ["a".repeat(200)] }, { q: ["a".repeat(201)] }],
  ])("bounds %s on both client create and update", (_name, accepted, rejected) => {
    for (const [schema, base] of [
      [ZClientResponseInput, createInput],
      [ZClientResponseUpdateInput, input],
    ] as const) {
      expect(schema.safeParse({ ...base, choiceIds: accepted }).success).toBe(true);
      expect(schema.safeParse({ ...base, choiceIds: rejected }).success).toBe(false);
    }
  });

  test("rejects NULL bytes and keeps nested metadata from bypassing the bounded write contract", () => {
    expect(
      ZClientResponseUpdateInput.safeParse({ ...input, choiceIds: { q: ["other\u0000"] } }).success
    ).toBe(false);
    const parsed = ZClientResponseInput.parse({
      ...createInput,
      meta: { choiceIds: { q: Array(1_001).fill("other") } },
    });
    expect(parsed.meta).not.toHaveProperty("choiceIds");
    // Persisted records use the read schema: a new write cap cannot make old rows unreadable.
    expect(ZResponseMeta.safeParse({ choiceIds: { q: Array(1_001).fill(null) } }).success).toBe(true);
  });
});
