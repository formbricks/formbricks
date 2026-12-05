import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test } from "vitest";
import { listSurveyInvites } from "./list";
import { type TSurveyInviteStatus, getSurveyInviteStatus } from "./status";

/**
 * Listing a survey's invites (spec 5.2). There is no status column, so the status filter is a set of
 * column conditions that must pick exactly the invites `getSurveyInviteStatus` names that status (ADR 0069).
 * The where clauses are read back from the query and evaluated against rows here, so a condition that drifts
 * from the status function, or a cursor that skips or repeats a row, fails.
 */

const NOW = new Date("2026-12-04T12:00:00.000Z");
const PAST = new Date("2026-12-01T00:00:00.000Z");
const FUTURE = new Date("2026-12-31T00:00:00.000Z");

type TRow = {
  id: string;
  surveyId: string;
  externalReference: string | null;
  contactId: string | null;
  workflowId: string | null;
  createdAt: Date;
  openedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
};

const row = (overrides: Partial<TRow> = {}): TRow => ({
  id: "invite01",
  surveyId: "survey1",
  externalReference: null,
  contactId: null,
  workflowId: null,
  createdAt: PAST,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  expiresAt: null,
  ...overrides,
});

// A small evaluator for the Prisma where operators the list uses.
const compare = (a: unknown, b: unknown): number => {
  const left = a instanceof Date ? a.getTime() : (a as string);
  const right = b instanceof Date ? b.getTime() : (b as string);
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const matchesCondition = (value: unknown, condition: unknown): boolean => {
  if (condition === null) return value === null;
  if (condition instanceof Date || typeof condition !== "object") return compare(value, condition) === 0;
  return Object.entries(condition as Record<string, unknown>).every(([operator, operand]) => {
    switch (operator) {
      case "not":
        return operand === null ? value !== null : compare(value, operand) !== 0;
      case "in":
        return (operand as unknown[]).includes(value);
      case "gt":
        return value !== null && compare(value, operand) > 0;
      case "gte":
        return value !== null && compare(value, operand) >= 0;
      case "lt":
        return value !== null && compare(value, operand) < 0;
      case "lte":
        return value !== null && compare(value, operand) <= 0;
      default:
        throw new Error(`The evaluator doesn't know '${operator}'`);
    }
  });
};

const matches = (candidate: TRow, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([key, condition]) => {
    if (key === "AND")
      return (condition as Record<string, unknown>[]).every((part) => matches(candidate, part));
    if (key === "OR")
      return (condition as Record<string, unknown>[]).some((part) => matches(candidate, part));
    return matchesCondition(candidate[key as keyof TRow], condition);
  });

type TListInput = Parameters<typeof listSurveyInvites>[0];

const list = async (
  options: Partial<Omit<TListInput, "filter">> & { filter?: Partial<TListInput["filter"]> } = {}
) => {
  await listSurveyInvites({
    direction: "desc",
    limit: 50,
    after: null,
    includeTotalCount: false,
    now: NOW,
    ...options,
    filter: { surveyId: "survey1", ...options.filter },
  });
  return prisma.surveyInvite.findMany.mock.calls.at(-1)![0] as {
    where: Record<string, unknown>;
    orderBy: unknown;
    take: number;
  };
};

// Every combination of the five timestamps, the expiry as none, passed or still ahead.
const everyTimestampCombination = (): TRow[] => {
  const rows: TRow[] = [];
  let n = 0;
  for (const expiresAt of [null, PAST, FUTURE])
    for (const openedAt of [null, PAST])
      for (const startedAt of [null, PAST])
        for (const completedAt of [null, PAST])
          for (const revokedAt of [null, PAST]) {
            n += 1;
            rows.push(row({ id: `invite${n}`, expiresAt, openedAt, startedAt, completedAt, revokedAt }));
          }
  return rows;
};

const STATUSES: TSurveyInviteStatus[] = ["created", "opened", "started", "expired", "revoked", "completed"];

beforeEach(() => {
  prisma.surveyInvite.findMany.mockResolvedValue([]);
});

describe("the status filter", () => {
  test.each(STATUSES)("'%s' selects exactly the invites whose status reads as it", async (status) => {
    const { where } = await list({ filter: { statuses: [status] } });
    const rows = everyTimestampCombination();

    const selected = rows.filter((candidate) => matches(candidate, where)).map((candidate) => candidate.id);
    const expected = rows
      .filter((candidate) => getSurveyInviteStatus(candidate, NOW) === status)
      .map((candidate) => candidate.id);

    expect(expected.length).toBeGreaterThan(0);
    expect(selected).toEqual(expected);
  });

  test("an invite is expired from the instant of its expiry, as the status function reads it", async () => {
    const { where: expired } = await list({ filter: { statuses: ["expired"] } });
    const { where: created } = await list({ filter: { statuses: ["created"] } });

    expect(matches(row({ expiresAt: NOW }), expired)).toBe(true);
    expect(matches(row({ expiresAt: NOW }), created)).toBe(false);
  });

  test("several statuses select the invites of any of them", async () => {
    const { where } = await list({ filter: { statuses: ["opened", "revoked"] } });

    const selected = everyTimestampCombination().filter((candidate) => matches(candidate, where));

    expect(new Set(selected.map((candidate) => getSurveyInviteStatus(candidate, NOW)))).toEqual(
      new Set(["opened", "revoked"])
    );
  });
});

describe("the other filters", () => {
  test("only the survey's own invites are listed", async () => {
    const { where } = await list();

    expect(matches(row(), where)).toBe(true);
    expect(matches(row({ surveyId: "survey2" }), where)).toBe(false);
  });

  test("external references, contact and workflow narrow the list", async () => {
    const { where } = await list({
      filter: { externalReferences: ["order-1", "order-2"], contactId: "contact1", workflowId: "workflow1" },
    });
    const wanted = row({ externalReference: "order-2", contactId: "contact1", workflowId: "workflow1" });

    expect(matches(wanted, where)).toBe(true);
    expect(matches({ ...wanted, externalReference: "order-3" }, where)).toBe(false);
    expect(matches({ ...wanted, externalReference: null }, where)).toBe(false);
    expect(matches({ ...wanted, contactId: "contact2" }, where)).toBe(false);
    expect(matches({ ...wanted, workflowId: null }, where)).toBe(false);
  });

  test("the creation window honours inclusive and exclusive bounds", async () => {
    const start = new Date("2026-12-02T00:00:00.000Z");
    const end = new Date("2026-12-03T00:00:00.000Z");

    const { where: inclusive } = await list({ filter: { createdAtGte: start, createdAtLte: end } });
    expect(matches(row({ createdAt: start }), inclusive)).toBe(true);
    expect(matches(row({ createdAt: end }), inclusive)).toBe(true);
    expect(matches(row({ createdAt: PAST }), inclusive)).toBe(false);

    const { where: exclusive } = await list({ filter: { createdAtGt: start, createdAtLt: end } });
    expect(matches(row({ createdAt: start }), exclusive)).toBe(false);
    expect(matches(row({ createdAt: end }), exclusive)).toBe(false);
    expect(matches(row({ createdAt: new Date("2026-12-02T12:00:00.000Z") }), exclusive)).toBe(true);
  });
});

describe("pages", () => {
  // Three invites made in the same instant (one create call) and one made earlier.
  const SAME_INSTANT = new Date("2026-12-02T00:00:00.000Z");
  const rows = [
    row({ id: "a", createdAt: SAME_INSTANT }),
    row({ id: "b", createdAt: SAME_INSTANT }),
    row({ id: "c", createdAt: SAME_INSTANT }),
    row({ id: "z", createdAt: PAST }),
  ];

  test("newest first, a page continues strictly after its cursor, ties broken by id", async () => {
    const { where, orderBy } = await list({ direction: "desc", after: { createdAt: SAME_INSTANT, id: "b" } });

    expect(orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(rows.filter((candidate) => matches(candidate, where)).map((candidate) => candidate.id)).toEqual([
      "a",
      "z",
    ]);
  });

  test("oldest first, a page continues strictly after its cursor, ties broken by id", async () => {
    const { where, orderBy } = await list({ direction: "asc", after: { createdAt: SAME_INSTANT, id: "b" } });

    expect(orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(rows.filter((candidate) => matches(candidate, where)).map((candidate) => candidate.id)).toEqual([
      "c",
    ]);
  });

  test("a cursor page keeps the filters", async () => {
    const { where } = await list({
      filter: { statuses: ["revoked"] },
      after: { createdAt: FUTURE, id: "x" },
    });

    expect(matches(row({ revokedAt: PAST }), where)).toBe(true);
    expect(matches(row(), where)).toBe(false);
  });

  test("asks for one row beyond the page, so the caller can tell another page follows", async () => {
    const { take } = await list({ limit: 25 });

    expect(take).toBe(26);
  });

  test("the total counts every invite the filter matches, not only those after the cursor", async () => {
    prisma.surveyInvite.count.mockResolvedValue(4);
    const result = await listSurveyInvites({
      filter: { surveyId: "survey1", statuses: ["created"] },
      direction: "desc",
      limit: 1,
      after: { createdAt: NOW, id: "b" },
      includeTotalCount: true,
      now: NOW,
    });

    const { where } = prisma.surveyInvite.count.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(result.totalCount).toBe(4);
    expect(matches(row({ createdAt: FUTURE }), where)).toBe(true);
    expect(matches(row({ openedAt: PAST }), where)).toBe(false);
  });

  test("without a request for the total, none is counted", async () => {
    const result = await listSurveyInvites({
      filter: { surveyId: "survey1" },
      direction: "desc",
      limit: 50,
      after: null,
      includeTotalCount: false,
      now: NOW,
    });

    expect(result.totalCount).toBeNull();
    expect(prisma.surveyInvite.count).not.toHaveBeenCalled();
  });
});
