import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SurveyWriteAfterCommitError, runInSurveyWriteTransaction } from "./write-transaction";

vi.mock("server-only", () => ({}));

beforeEach(() => {
  // The write runs as a committed transaction would: once, with a client of its own.
  vi.mocked(prisma.$transaction).mockImplementation(async (write) => write(prisma));
});

describe("runInSurveyWriteTransaction", () => {
  test("runs every after-commit effect, in order, once the write has committed", async () => {
    const ran: string[] = [];

    const result = await runInSurveyWriteTransaction(({ afterCommit }) => {
      afterCommit(() => Promise.resolve(ran.push("first")));
      afterCommit(() => Promise.resolve(ran.push("second")));
      return Promise.resolve("written");
    });

    expect(result).toBe("written");
    expect(ran).toEqual(["first", "second"]);
  });

  test("still runs the effects after one that fails, and reports every failure with the write's result", async () => {
    const ran: string[] = [];
    const scheduling = new Error("scheduling failed");
    const cache = new Error("cache invalidation failed");

    const error = await runInSurveyWriteTransaction(({ afterCommit }) => {
      afterCommit(() => Promise.reject(scheduling));
      afterCommit(() => Promise.resolve(ran.push("subscription")));
      afterCommit(() => Promise.reject(cache));
      return Promise.resolve("written");
    }).catch((thrown: unknown) => thrown);

    expect(ran).toEqual(["subscription"]);
    expect(error).toBeInstanceOf(SurveyWriteAfterCommitError);
    expect((error as SurveyWriteAfterCommitError).result).toBe("written");
    expect((error as SurveyWriteAfterCommitError).cause).toEqual(
      new AggregateError([scheduling, cache], "2 after-commit effects failed")
    );
  });
});
