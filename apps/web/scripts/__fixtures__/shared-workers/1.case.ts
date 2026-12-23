import { vi } from "vitest";
import { expectCleanStartAndLeaveState } from "./leave-state-behind";
import "./mocked";

// The automatic mock in the files after this one must not get this factory's module.
vi.mock("./mocked", () => ({ onlyInThisFile: true }));

expectCleanStartAndLeaveState();
