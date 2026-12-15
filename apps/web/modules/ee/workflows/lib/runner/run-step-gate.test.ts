import { beforeEach, describe, expect, test, vi } from "vitest";
import { checkBeforeWorkflowStep, getWorkflowRunDeadline } from "./run-step-gate";

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { workflowRun: { findFirst } } }));

const DEADLINE = new Date("2026-12-09T10:20:00.000Z");

const limits = (now: string, isStopping = false) => ({
  deadline: DEADLINE,
  isStopping: () => isStopping,
  now: () => new Date(now),
});

const gate = (now: string, isStopping = false) =>
  checkBeforeWorkflowStep({ runId: "run_1", workspaceId: "ws_1", limits: limits(now, isStopping) });

beforeEach(() => {
  vi.clearAllMocks();
  findFirst.mockResolvedValue({ status: "running" });
});

describe("getWorkflowRunDeadline", () => {
  test("is one clock from the run's first start", () => {
    expect(getWorkflowRunDeadline(new Date("2026-12-09T10:00:00.000Z"), 20 * 60_000)).toEqual(DEADLINE);
  });
});

describe("checkBeforeWorkflowStep (ADR 0088)", () => {
  test("a running run before its deadline on a server that isn't stopping starts the step", async () => {
    expect(await gate("2026-12-09T10:19:59.999Z")).toBe("go");
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "run_1", workspaceId: "ws_1" },
      select: { status: true },
    });
  });

  test("at the deadline the run stops for its time limit, also on a stopping server", async () => {
    expect(await gate("2026-12-09T10:20:00.000Z")).toBe("time_limit");
    expect(await gate("2026-12-09T10:25:00.000Z", true)).toBe("time_limit");
  });

  test("a run something else ended, or one that is gone, stops without starting the step", async () => {
    findFirst.mockResolvedValueOnce({ status: "failed" });
    expect(await gate("2026-12-09T10:00:00.000Z")).toBe("not_running");
    findFirst.mockResolvedValueOnce(null);
    expect(await gate("2026-12-09T10:00:00.000Z")).toBe("not_running");
  });

  test("a stopping server starts no step and hands the run on", async () => {
    expect(await gate("2026-12-09T10:00:00.000Z", true)).toBe("stopping");
  });
});
