import { afterEach, describe, expect, test, vi } from "vitest";
import { PrismaErrorType } from "../types/error";
import {
  hasPrismaErrorCode,
  isForeignKeyConstraintError,
  isPrismaKnownRequestError,
  isTransactionConflictError,
  isUniqueConstraintError,
  prismaErrorMetaIncludes,
  retryOnTransactionConflict,
} from "./errors";
import { Prisma, type PrismaClientKnownRequestError } from "./prisma";

const knownError = (code: string): PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError("boom", { code, clientVersion: "test" });

const uniqueViolation = knownError(PrismaErrorType.UniqueConstraintViolation);
const recordNotFound = knownError(PrismaErrorType.RelatedRecordNotFound);

describe("isPrismaKnownRequestError", () => {
  test("matches any known request error when no code is given", () => {
    expect(isPrismaKnownRequestError(uniqueViolation)).toBe(true);
    expect(isPrismaKnownRequestError(recordNotFound)).toBe(true);
  });

  test("narrows to a specific code", () => {
    expect(isPrismaKnownRequestError(uniqueViolation, PrismaErrorType.UniqueConstraintViolation)).toBe(true);
    expect(isPrismaKnownRequestError(recordNotFound, PrismaErrorType.UniqueConstraintViolation)).toBe(false);
  });

  test("narrows to any of several codes", () => {
    expect(
      isPrismaKnownRequestError(
        recordNotFound,
        PrismaErrorType.RecordNotFound,
        PrismaErrorType.RelatedRecordNotFound
      )
    ).toBe(true);
    expect(
      isPrismaKnownRequestError(
        uniqueViolation,
        PrismaErrorType.RecordNotFound,
        PrismaErrorType.RelatedRecordNotFound
      )
    ).toBe(false);
  });

  test("is false for non-Prisma errors and look-alikes", () => {
    expect(isPrismaKnownRequestError(new Error("plain"))).toBe(false);
    expect(isPrismaKnownRequestError({ code: "P2002" })).toBe(false);
    expect(isPrismaKnownRequestError(null)).toBe(false);
    expect(isPrismaKnownRequestError(undefined)).toBe(false);
  });
});

describe("hasPrismaErrorCode", () => {
  test("is true when the error carries one of the given codes", () => {
    expect(hasPrismaErrorCode(uniqueViolation, PrismaErrorType.UniqueConstraintViolation)).toBe(true);
    expect(
      hasPrismaErrorCode(
        recordNotFound,
        PrismaErrorType.RecordNotFound,
        PrismaErrorType.RelatedRecordNotFound
      )
    ).toBe(true);
  });

  test("is false when the error carries none of them", () => {
    expect(hasPrismaErrorCode(recordNotFound, PrismaErrorType.UniqueConstraintViolation)).toBe(false);
  });
});

describe("isUniqueConstraintError", () => {
  test("is true only for a P2002 unique-constraint violation", () => {
    expect(isUniqueConstraintError(uniqueViolation)).toBe(true);
    expect(isUniqueConstraintError(recordNotFound)).toBe(false);
    expect(isUniqueConstraintError(new Error("plain"))).toBe(false);
  });
});

describe("type narrowing", () => {
  test("narrows to PrismaClientKnownRequestError so callers can read code/meta", () => {
    const error: unknown = new Prisma.PrismaClientKnownRequestError("dup", {
      code: PrismaErrorType.UniqueConstraintViolation,
      clientVersion: "test",
      meta: { target: ["email"] },
    });

    if (!isUniqueConstraintError(error)) {
      throw new Error("expected isUniqueConstraintError to narrow");
    }
    // These accesses must compile (proves the guard yields PrismaClientKnownRequestError,
    // not the namespaced type that resolves to `any`) and be correct at runtime.
    expect(error.code).toBe("P2002");
    expect(error.meta?.target).toEqual(["email"]);
  });

  test("the negative branch stays usable (regression guard against never-collapse)", () => {
    const error: unknown = new Error("plain");

    if (isPrismaKnownRequestError(error)) {
      throw new Error("unexpected");
    }

    // The guard must return false for a plain Error, leaving `error` usable. The compile-time
    // counterpart of this regression is enforced by the refactored source files: if the helper
    // predicate used the namespaced `Prisma.PrismaClientKnownRequestError` (which is `any` in
    // type position), their post-guard `error.message` accesses would narrow to `never` and fail
    // typecheck.
    expect(error).toBeInstanceOf(Error);
  });
});

describe("isTransactionConflictError", () => {
  test("is true for a P2034 transaction conflict", () => {
    expect(isTransactionConflictError(knownError(PrismaErrorType.TransactionConflict))).toBe(true);
  });

  test("is true for a deadlock the driver adapter surfaces as a plain error", () => {
    expect(isTransactionConflictError(new Error("deadlock detected"))).toBe(true);
    expect(isTransactionConflictError(new Error("SQLSTATE 40P01"))).toBe(true);
  });

  // The shape the pg driver adapter throws for a Serializable conflict, as measured against real Postgres
  // by `integration/last-owner-race.integration.test.ts`: no P2034, only its own `cause`.
  test("is true for a serialization failure the driver adapter reports in its cause", () => {
    const adapterError = (cause: Record<string, unknown>) =>
      Object.assign(new Error("TransactionWriteConflict"), { name: "DriverAdapterError", cause });

    expect(
      isTransactionConflictError(
        adapterError({
          originalCode: "40001",
          originalMessage: "could not serialize access due to read/write dependencies among transactions",
          kind: "TransactionWriteConflict",
        })
      )
    ).toBe(true);
    expect(isTransactionConflictError(adapterError({ originalCode: "40001" }))).toBe(true);
    expect(
      isTransactionConflictError(adapterError({ originalCode: "23505", kind: "UniqueConstraintViolation" }))
    ).toBe(false);
  });

  test.each([
    ["40001", true],
    ["40P01", true],
    ["55P03", false],
    ["57014", false],
  ])(
    "classifies SQLSTATE %s from Prisma's raw-query error as a conflict only after a conflict rollback",
    (code, expected) => {
      const error = new Prisma.PrismaClientKnownRequestError("Raw query failed", {
        code: "P2010",
        clientVersion: "test",
        meta: { driverAdapterError: { cause: { originalCode: code } } },
      });
      expect(isTransactionConflictError(error)).toBe(expected);
    }
  );

  test("is false for other errors", () => {
    expect(isTransactionConflictError(uniqueViolation)).toBe(false);
    expect(isTransactionConflictError(new Error("plain"))).toBe(false);
    expect(isTransactionConflictError(null)).toBe(false);
  });
});

describe("retryOnTransactionConflict", () => {
  const conflict = knownError(PrismaErrorType.TransactionConflict);

  afterEach(() => {
    vi.useRealTimers();
  });

  test("returns the first successful result", async () => {
    const operation = vi.fn().mockResolvedValue("ok");

    await expect(retryOnTransactionConflict(operation)).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  test("runs the operation again after a conflict, with a backoff in between", async () => {
    vi.useFakeTimers();
    const operation = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValue("ok");

    const result = retryOnTransactionConflict(operation);
    await vi.advanceTimersByTimeAsync(0);
    expect(operation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(25);
    await expect(result).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test("gives up after maxAttempts and rethrows the last conflict", async () => {
    vi.useFakeTimers();
    const operation = vi.fn().mockRejectedValue(conflict);

    // eslint-disable-next-line vitest/valid-expect -- awaited below, once the fake timers have fired the rejection
    const assertion = expect(retryOnTransactionConflict(operation, { maxAttempts: 3 })).rejects.toBe(
      conflict
    );
    await vi.runAllTimersAsync();
    await assertion;
    expect(operation).toHaveBeenCalledTimes(3);
  });

  test("rethrows a non-conflict error at once", async () => {
    const failure = new Error("plain");
    const operation = vi.fn().mockRejectedValue(failure);

    await expect(retryOnTransactionConflict(operation)).rejects.toBe(failure);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});

describe("isForeignKeyConstraintError", () => {
  test("matches P2003 only", () => {
    expect(isForeignKeyConstraintError(knownError(PrismaErrorType.ForeignKeyConstraintViolation))).toBe(true);
    expect(isForeignKeyConstraintError(uniqueViolation)).toBe(false);
  });

  test("rejects anything that is not a Prisma known request error, even one carrying the code", () => {
    expect(isForeignKeyConstraintError({ code: "P2003" })).toBe(false);
    expect(isForeignKeyConstraintError(new Error("P2003"))).toBe(false);
    expect(isForeignKeyConstraintError(null)).toBe(false);
  });
});

describe("prismaErrorMetaIncludes", () => {
  // The shape Prisma 7 + @prisma/adapter-pg produces for a P2003: the constraint name sits under
  // meta.driverAdapterError.cause, not at the top level.
  const adapterP2003 = new Prisma.PrismaClientKnownRequestError("boom", {
    code: "P2003",
    clientVersion: "test",
    meta: {
      modelName: "FeedbackSource",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          kind: "ForeignKeyConstraintViolation",
          originalCode: "23503",
          constraint: { index: "FeedbackSource_feedbackDirectoryId_workspaceId_fkey" },
        },
      },
    },
  });

  test("finds a needle nested under the driver adapter's cause", () => {
    expect(prismaErrorMetaIncludes(adapterP2003, "FeedbackSource_feedbackDirectoryId_workspaceId_fkey")).toBe(
      true
    );
  });

  test("finds a needle in a top-level value and inside an array", () => {
    const legacy = new Prisma.PrismaClientKnownRequestError("boom", {
      code: "P2003",
      clientVersion: "test",
      meta: { field_name: "FeedbackSource_fkey (index)", columns: ["feedbackDirectoryId", "workspaceId"] },
    });
    expect(prismaErrorMetaIncludes(legacy, "FeedbackSource_fkey")).toBe(true);
    expect(prismaErrorMetaIncludes(legacy, "feedbackDirectoryId", "workspaceId")).toBe(true);
  });

  test("requires every needle, not just one", () => {
    expect(prismaErrorMetaIncludes(adapterP2003, "FeedbackSource", "nope")).toBe(false);
  });

  test("is false when meta is absent or holds no strings", () => {
    expect(prismaErrorMetaIncludes(knownError(PrismaErrorType.ForeignKeyConstraintViolation), "x")).toBe(
      false
    );
    const numeric = new Prisma.PrismaClientKnownRequestError("boom", {
      code: "P2003",
      clientVersion: "test",
      meta: { count: 3 },
    });
    expect(prismaErrorMetaIncludes(numeric, "3")).toBe(false);
  });
});
