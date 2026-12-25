import { vi } from "vitest";
import type { WorkflowsLogger } from "../services/ports";

export const makeLogger = () => ({
  warn: vi.fn<WorkflowsLogger["warn"]>(),
  error: vi.fn<WorkflowsLogger["error"]>(),
});
