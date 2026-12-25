import { describe, expect, test } from "vitest";
import { z } from "zod";
import { boundedSchema } from "./bounded-parse";
import { V3_INVALID_PARAMS_MAX } from "./invalid-params";

const entries = <T>(count: number, entry: (index: number) => T): T[] =>
  Array.from({ length: count }, (_unused, index) => entry(index));

const issuesOf = (result: z.ZodSafeParseResult<unknown>) => (result.success ? [] : result.error.issues);

describe("boundedSchema", () => {
  const item = z.object({ id: z.string(), label: z.string() });

  // Each side of an intersection is walked once per value: a recursive one was walked once per side at
  // every level, 2^depth.
  test("walks a recursive intersection in linear time", () => {
    let checks = 0;
    const leaf = z.string().superRefine(() => {
      checks += 1;
    });
    type TNode = { children: string[]; next?: TNode };
    const node: z.ZodType<TNode> = z.lazy(() =>
      z.object({ children: z.array(leaf), next: node.optional() }).and(z.object({ children: z.array(leaf) }))
    );
    const depth = 14;
    const build = (level: number): unknown => ({
      children: entries(300, () => "ok"),
      ...(level < depth ? { next: build(level + 1) } : { next: 0 }),
    });

    boundedSchema(node).safeParse(build(0));

    expect(checks).toBeLessThan((depth + 1) * 300 * 6);
  });

  // Where Zod accepts something the walk could misjudge on its own, the guard defers to Zod.
  describe("agrees with Zod above the threshold", () => {
    const padding = { pad: entries(300, (index) => index) };
    const withPad = (shape: Record<string, z.ZodType>) => z.object({ ...shape, pad: z.array(z.number()) });
    const cyclic = () => {
      const value: Record<string, unknown> = { a: "x", ...padding };
      value.self = value;
      return value;
    };
    type TLoop = { next?: TLoop; pad: number[] };
    const loop: z.ZodType<TLoop> = z.lazy(() =>
      z.object({ next: loop.optional(), pad: z.array(z.number()) })
    );
    const looped = () => {
      const value: Record<string, unknown> = { ...padding };
      value.next = value;
      return value;
    };

    test.each<[string, z.ZodType, () => unknown]>([
      [
        "a numeric-key record",
        withPad({ byIndex: z.record(z.number(), z.string()) }),
        () => ({ byIndex: { 1: "a", 2: "b" }, ...padding }),
      ],
      [
        "a loose record",
        withPad({ labels: z.looseRecord(z.enum(["a"]), z.string()) }),
        () => ({ labels: { a: "x", other: 1 }, ...padding }),
      ],
      [
        "a codec",
        withPad({
          when: z.codec(z.iso.datetime(), z.date(), {
            decode: (s) => new Date(s),
            encode: (d) => d.toISOString(),
          }),
        }),
        () => ({ when: "2026-01-01T00:00:00Z", ...padding }),
      ],
      ["an absent exactOptional key", withPad({ note: z.string().exactOptional() }), () => ({ ...padding })],
      [
        "a `__proto__` record key",
        withPad({ labels: z.record(z.string(), z.string()) }),
        () => ({ labels: JSON.parse('{"__proto__":"x","a":"b"}') as unknown, ...padding }),
      ],
      [
        "a numeric key holding a big value",
        z.record(z.number(), z.object({ items: z.array(z.number()) })),
        () => ({ 1: { items: entries(300, (index) => index) } }),
      ],
      [
        "a loose record passing a big value through",
        z.looseRecord(z.enum(["a"]), z.string()),
        () => ({ a: "x", other: { items: entries(300, (index) => index) } }),
      ],
      [
        "a refined record whose keys Zod reads as numbers",
        z.record(z.number(), z.string()).refine((record) => Object.keys(record).length >= 2),
        () => Object.fromEntries(entries(300, (index) => [String(index), "x"])),
      ],
      [
        "a union branch whose exactOptional literal is absent",
        z.union([
          z.object({ kind: z.literal("a").exactOptional(), list: z.array(z.string()) }),
          z.object({ other: z.string().optional(), list: z.array(z.number()) }),
        ]),
        () => ({ list: entries(300, () => "x") }),
      ],
      [
        "a loose object's extra keys named like prototype members",
        z.looseObject({ pad: z.array(z.number()) }),
        () => ({
          ...padding,
          constructor: 1,
          toString: 2,
          hasOwnProperty: 3,
          ["__proto__"]: 4,
        }),
      ],
      [
        "a union branch whose pipe input merges a conflicting intersection",
        z.union([
          z.any(),
          z.object({
            items: z
              .array(
                z.object({ a: z.string().transform((value) => `${value}!`) }).and(z.object({ a: z.string() }))
              )
              .pipe(z.any()),
          }),
        ]),
        () => ({ items: entries(300, () => ({ a: "x" })) }),
      ],
      [
        "a discriminated union whose discriminator several branches may omit",
        z.discriminatedUnion(
          "kind",
          [
            z.object({ kind: z.literal("a").optional(), x: z.array(z.number()) }),
            z.object({ kind: z.literal("b").optional(), y: z.array(z.number()) }),
          ],
          { unionFallback: true }
        ),
        () => ({ y: entries(300, (index) => index) }),
      ],
      [
        "a loose record over an enum, with extra keys",
        z.looseRecord(z.enum(["k1"]), z.string()),
        () => ({ k1: "ok", ...Object.fromEntries(entries(300, (index) => [`x${index}`, "ok"])) }),
      ],
      [
        "an exhaustive record over a literal union",
        z.record(z.union([z.literal("a"), z.literal("b")]), z.array(z.number())),
        () => ({ a: entries(150, (index) => index), b: entries(150, (index) => index) }),
      ],
      [
        "a record with a `__proto__` key Zod skips",
        z.record(z.string(), z.string()),
        () => ({
          ...(JSON.parse('{"__proto__":1}') as Record<string, unknown>),
          ...Object.fromEntries(entries(300, (index) => [`k${index}`, "x"])),
        }),
      ],
      [
        "a catchall object with a `__proto__` key Zod skips",
        z.object({}).catchall(z.string()),
        () => ({
          ...(JSON.parse('{"__proto__":1}') as Record<string, unknown>),
          ...Object.fromEntries(entries(300, (index) => [`k${index}`, "x"])),
        }),
      ],
      [
        "a shape that declares a `__proto__` key",
        z.object({ ["__proto__"]: z.string(), pad: z.array(z.number()) }),
        () => ({ ...(JSON.parse('{"__proto__":1}') as Record<string, unknown>), ...padding }),
      ],
      ["a value that contains itself", withPad({ a: z.string() }), cyclic],
      ["a value that contains itself, under a recursive schema", loop, looped],
    ])("%s", (_name, schema, build) => {
      expect(boundedSchema(schema).safeParse(build()).success).toBe(schema.safeParse(build()).success);
    });
  });

  // A field wrapper (exactOptional) and a codec's input side are split like anything else, not parsed
  // whole with a big value under them.
  test.each<[string, (inner: z.ZodType) => z.ZodType]>([
    ["exactOptional", (inner) => z.object({ list: inner.exactOptional() })],
    [
      "a codec's input side",
      (inner) =>
        z.object({
          list: z.codec(inner, z.array(z.string()), {
            decode: (value) => value as string[],
            encode: (value) => value,
          }),
        }),
    ],
  ])("stops checking a big value under %s at the cap", (_name, build) => {
    let checks = 0;
    const leaf = z.string().superRefine((_value, ctx) => {
      checks += 1;
      ctx.addIssue({ code: "custom", message: "bad" });
    });

    const issues = issuesOf(
      boundedSchema(build(z.array(leaf))).safeParse({ list: entries(5000, () => "x") })
    );

    expect(issues).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(checks).toBeLessThan(500);
  });

  // An absent discriminator is judged by its absence: checked as `undefined`, an exactOptional one
  // matched no branch and the union was parsed whole.
  test("splits a discriminated union whose exactOptional discriminator is absent", () => {
    let checks = 0;
    const leaf = z.string().superRefine((_value, ctx) => {
      checks += 1;
      ctx.addIssue({ code: "custom", message: "bad" });
    });
    const schema = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a").exactOptional(), items: z.array(leaf) }),
      z.object({ kind: z.literal("b"), other: z.string() }),
    ]);

    const issues = issuesOf(boundedSchema(schema).safeParse({ items: entries(5000, () => "x") }));

    expect(issues).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(checks).toBeLessThan(500);
  });

  // Zod reads an absent key through `in`, so a field's absence verdict depends on its key: one schema
  // used under `constructor` must not decide it for the same schema under another key.
  test("judges a field's absence per key", () => {
    const shared = z.literal("a").exactOptional();
    const pad = { pad: entries(300, (index) => index) };
    const first = z.object({ constructor: shared, pad: z.array(z.number()) });
    const union = z.union([
      z.object({ kind: shared, list: z.array(z.number()) }),
      z.object({ other: z.string(), list: z.array(z.number()) }),
    ]);

    boundedSchema(first).safeParse(pad);
    const value = { list: entries(300, (index) => index) };

    expect(boundedSchema(union).safeParse(value).success).toBe(union.safeParse(value).success);
  });

  // Checked alone, a subtree can reach an intersection merge the whole parse never would, and Zod throws
  // on a conflicting merge; the guard reports that as a problem instead of a 500.
  test("reports a conflicting intersection merge instead of throwing", () => {
    const conflict = z
      .object({ a: z.string().transform((value) => `${value}!`) })
      .and(z.object({ a: z.string() }));
    const schema = z.object({ items: z.array(z.object({ c: conflict })) });

    const result = boundedSchema(schema).safeParse({ items: entries(300, () => ({ c: { a: "x" } })) });

    expect(result.success).toBe(false);
  });

  // A big intersection at a pipe's input: each side passes on its own, and only parsing the input to feed
  // the output side reaches the merge, which Zod throws on.
  test("reports a conflicting merge at a pipe's input instead of throwing", () => {
    const schema = z.object({
      x: z
        .array(z.number().transform((value) => value + 1))
        .and(z.array(z.number()))
        .pipe(z.any()),
    });

    const result = boundedSchema(schema).safeParse({ x: entries(300, (index) => index) });

    expect(result.success).toBe(false);
  });

  // A refused key is judged on its own: the big value under it is not parsed whole.
  test("walks the value under a refused key instead of parsing it whole", () => {
    let checks = 0;
    const leaf = z.string().superRefine((_value, ctx) => {
      checks += 1;
      ctx.addIssue({ code: "custom", message: "bad" });
    });
    const schema = z.record(z.enum(["a"]), z.array(leaf));

    const issues = issuesOf(boundedSchema(schema).safeParse({ b: entries(5000, () => "x") }));

    expect(issues.length).toBeGreaterThan(0);
    expect(checks).toBe(0);
  });

  test("keeps the schema's output side for JSON Schema generation", () => {
    const schema = z.object({ items: z.array(item).max(5) });

    expect(z.toJSONSchema(boundedSchema(schema), { io: "output", unrepresentable: "any" })).toMatchObject({
      properties: { items: { type: "array", maxItems: 5 } },
    });
  });
});
