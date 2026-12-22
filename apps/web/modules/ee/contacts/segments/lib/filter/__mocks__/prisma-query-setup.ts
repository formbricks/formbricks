import { prisma } from "@/lib/__mocks__/database";
import { vi } from "vitest";

/**
 * A Prisma where clause read as nested plain data, so a test can assert on its shape. Every key reads
 * as present: a missing one fails the assertion that reads it rather than the type check.
 */
type TClauseTree = { [key: string]: TClauseTree };
export const asClauseTree = (value: unknown) => value as TClauseTree;

export const mockQueryRawUnsafe = prisma.$queryRawUnsafe;
export const mockFindFirst = vi.mocked(prisma.contactAttribute.findFirst, { partial: true });

vi.mock("../../segments", () => ({
  getSegment: vi.fn(),
}));

vi.mock("react", () => ({
  cache: <T>(fn: T) => fn,
}));
