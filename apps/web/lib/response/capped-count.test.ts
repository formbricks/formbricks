import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { countResponsesMatching } from "./capped-count";
import { RESPONSE_COUNT_CAP } from "./count-cap";

vi.mock("@formbricks/database", () => ({ prisma: { $queryRaw: vi.fn() } }));

const where = Prisma.sql`r."surveyId" = ${"survey-1"}`;

const lastStatement = () => {
  const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as unknown as [
    TemplateStringsArray,
    ...unknown[],
  ];
  const sql = Prisma.sql(strings, ...values);
  return { text: sql.sql.replaceAll(/\s+/g, " "), values: sql.values };
};

describe("countResponsesMatching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // An ORDER BY makes PostgreSQL find and sort every match before the LIMIT applies, which is what
  // Prisma's `count({ take })` did (ENG-3799). The cap only bounds the work without one.
  test("caps with an unordered LIMIT subquery and reports eq below the cap", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 3n }]);

    const result = await countResponsesMatching(where, "capped");

    const { text, values } = lastStatement();
    expect(text).toContain(`FROM (SELECT 1 FROM "Response" r WHERE r."surveyId" = ? LIMIT ?) AS capped`);
    expect(text).not.toMatch(/ORDER BY/i);
    expect(values).toEqual(["survey-1", RESPONSE_COUNT_CAP]);
    expect(result).toEqual({ count: 3, relation: "eq" });
  });

  test("reports gte when the count reaches the cap", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: BigInt(RESPONSE_COUNT_CAP) }]);

    expect(await countResponsesMatching(where, "capped")).toEqual({
      count: RESPONSE_COUNT_CAP,
      relation: "gte",
    });
  });

  test("never raises the cap above RESPONSE_COUNT_CAP, but can narrow it", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 5n }]);

    await countResponsesMatching(where, "capped", RESPONSE_COUNT_CAP * 10);
    expect(lastStatement().values.at(-1)).toBe(RESPONSE_COUNT_CAP);

    vi.mocked(prisma.$queryRaw).mockClear();
    expect(await countResponsesMatching(where, "capped", 5)).toEqual({ count: 5, relation: "gte" });
    expect(lastStatement().values.at(-1)).toBe(5);
  });

  test("counts every match with no LIMIT when exact, and always reports eq", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: BigInt(RESPONSE_COUNT_CAP + 1) }]);

    const result = await countResponsesMatching(where, "exact");

    const { text, values } = lastStatement();
    expect(text).toContain(`SELECT count(*)::bigint AS count FROM "Response" r WHERE r."surveyId" = ?`);
    expect(text).not.toMatch(/LIMIT|ORDER BY/i);
    expect(values).toEqual(["survey-1"]);
    expect(result).toEqual({ count: RESPONSE_COUNT_CAP + 1, relation: "eq" });
  });

  test("reads an empty result as zero", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    expect(await countResponsesMatching(where, "capped")).toEqual({ count: 0, relation: "eq" });
  });
});
