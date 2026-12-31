import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    embeddedData: {
      findMany: vi.fn(),
      count: vi.fn(),
      createManyAndReturn: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    surveyEmbeddedData: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    survey: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    response: { findFirst: vi.fn() },
  },
}));
vi.mock("react", () => ({ cache: <T>(fn: T) => fn }));

export const workspaceId = "clww1234567890123456789012";
export const fieldId = "clff1234567890123456789012";
export const surveyId = "clss1234567890123456789012";

/** A stored shared row, as the select returns it. */
export const sharedRow = {
  id: fieldId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  source: "ingested" as const,
  dataType: "string" as const,
  defaultValue: null,
  locked: false,
  surveyId: null,
  workspaceId,
};

/** A reader's survey-visibility clause, as `getUserVisibleSurveyWhere` builds it for a plain member. */
export const visibleSurveyWhere = {
  OR: [{ visibility: "workspace" as const }, { ownerId: "cluu1234567890123456789012" }],
};
/** Resolved lazily: only the refusals that name surveys ask for it. */
export const resolveVisibleSurveyWhere = vi.fn<() => Promise<typeof visibleSurveyWhere>>();

const prismaError = (code: PrismaErrorType) =>
  new Prisma.PrismaClientKnownRequestError("Prisma refused the write", { code, clientVersion: "test" });
export const uniqueViolation = () => prismaError(PrismaErrorType.UniqueConstraintViolation);
/** A Prisma error the library has no answer of its own for. */
export const otherPrismaError = () => prismaError(PrismaErrorType.ForeignKeyConstraintViolation);
export const recordNotFound = () => prismaError(PrismaErrorType.RecordNotFound);

beforeEach(() => {
  vi.resetAllMocks();
  // The transaction's client is the same mock, so a test asserts one `embeddedData` whichever wrote.
  vi.mocked(prisma.$transaction).mockImplementation(((run: (tx: typeof prisma) => unknown) =>
    run(prisma)) as never);
  vi.mocked(prisma.embeddedData.count).mockResolvedValue(0);
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(0);
  resolveVisibleSurveyWhere.mockResolvedValue(visibleSurveyWhere);
});
