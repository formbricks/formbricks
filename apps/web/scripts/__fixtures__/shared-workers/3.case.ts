import { expect, test, vi } from "vitest";
import { expectCleanStartAndLeaveState } from "./leave-state-behind";
import { greet } from "./mocked";

vi.mock("./mocked");

expectCleanStartAndLeaveState();

test("gets its own automatic mock", () => {
  expect(vi.isMockFunction(greet)).toBe(true);
});
