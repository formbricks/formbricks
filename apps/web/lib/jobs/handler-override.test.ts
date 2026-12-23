import { describe, expect, test } from "vitest";
import { toJobHandlerOverride } from "./handler-override";

const context = { attempt: 1, jobId: "j", jobName: "workflow-run.process", maxAttempts: 3, queueName: "q" };

describe("toJobHandlerOverride", () => {
  test("passes on a handler's request to put its job back, which the runtime reads from the result", async () => {
    const override = toJobHandlerOverride(() =>
      Promise.resolve({ putBack: "later" as const, delayMs: 5_000 })
    );

    await expect(override({}, context)).resolves.toEqual({ putBack: "later", delayMs: 5_000 });
  });

  test("a handler that finishes its job returns nothing", async () => {
    const override = toJobHandlerOverride(() => Promise.resolve());

    await expect(override({}, context)).resolves.toBeUndefined();
  });
});
