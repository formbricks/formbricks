import { afterEach, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), fatal: vi.fn() } }));
vi.mock("./migration-runner", () => ({ applyMigrations: vi.fn() }));
vi.mock("node:readline", () => ({
  default: {
    createInterface: () => ({
      question: (_prompt: string, answer: (name: string) => void) => answer("private name"),
      close: vi.fn(),
    }),
  },
}));
vi.mock("node:fs/promises", () => ({
  default: {
    access: vi.fn().mockResolvedValue(undefined),
    readdir: vi.fn().mockResolvedValue(["20260101000000_private_name"]),
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test.each([
  { kind: "schema", run: () => import("./create-migration"), message: "Migration creation failed" },
  {
    kind: "data",
    run: () => import("./generate-data-migration"),
    message: "An error occurred while creating the migration",
  },
])("duplicate $kind migration exits without logging the supplied name", async ({ run, message }) => {
  const exit = vi.spyOn(process, "exit").mockImplementation(vi.fn<typeof process.exit>());

  await run();

  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  expect(logger.fatal).toHaveBeenCalledWith(
    { errName: "Error", errStack: expect.not.stringMatching(/private[ _]name/) as string },
    message
  );
});
