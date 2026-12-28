import { beforeEach, vi } from "vitest";
import type {
  WorkflowDelegate,
  WorkflowRowWithLastRun,
  WorkflowRunDelegate,
  WorkflowSampleDelegate,
  WorkflowScheduleDelegate,
  WorkflowScheduleRunDelegate,
  WorkflowVersionDelegate,
  WorkflowsDb,
  WorkflowsTransaction,
} from "../ports";
import type { WorkflowBrandKitStore } from "../send-email-brand-kits";
import { createWorkflowsService } from "../workflows.service";

export const surveyId = "cm9zr4q7i000108l84gozfggr";
export const workspaceId = "cm9zr4mps000008l8btfy1vtz";

export const definition = {
  schemaVersion: 1 as const,
  trigger: {
    id: "trigger",
    type: "trigger" as const,
    triggerType: "response.completed" as const,
    config: { surveyId, endingCardIds: [] },
  },
  nodes: [
    {
      id: "send-email",
      type: "action" as const,
      actionType: "send_email" as const,
      config: {
        from: "noreply@example.com",
        to: "support@example.com",
        replyTo: ["support@example.com"],
        subject: "Thanks",
        body: "Thanks for your response.",
        attachResponseData: true,
      },
    },
  ],
  edges: [{ id: "e1", source: "trigger", target: "send-email" }],
  entryNodeId: "trigger",
};

export const makeRow = (overrides: Partial<WorkflowRowWithLastRun> = {}): WorkflowRowWithLastRun => ({
  id: "cm9zr4t2b000208l8h2m1aq3c",
  createdAt: new Date("2026-06-11T09:30:00.000Z"),
  updatedAt: new Date("2026-06-12T09:30:00.000Z"),
  name: "Notify team",
  description: null,
  status: "draft",
  workspaceId,
  createdBy: null,
  creator: null,
  definition,
  runs: [],
  _count: { runs: 0 },
  ...overrides,
});

export const findMany = vi.fn<WorkflowDelegate["findMany"]>();
export const findUnique = vi.fn<WorkflowDelegate["findUnique"]>();
export const create = vi.fn<WorkflowDelegate["create"]>();
export const update = vi.fn<WorkflowDelegate["update"]>();
export const deleteFn = vi.fn<WorkflowDelegate["delete"]>();
export const updateMany = vi.fn<WorkflowDelegate["updateMany"]>();
export const count = vi.fn<WorkflowDelegate["count"]>();
export const versionFindFirst = vi.fn<WorkflowVersionDelegate["findFirst"]>();
export const versionCreate = vi.fn<WorkflowVersionDelegate["create"]>();
export const runFindMany = vi.fn<WorkflowRunDelegate["findMany"]>();
export const runFindUnique = vi.fn<WorkflowRunDelegate["findUnique"]>();
export const runCreate = vi.fn<WorkflowRunDelegate["create"]>();
const workflow = { findMany, findUnique, create, update, delete: deleteFn, updateMany, count };
const workflowVersion = { findFirst: versionFindFirst, create: versionCreate };
const workflowRun = { findMany: runFindMany, findUnique: runFindUnique, create: runCreate };
export const transaction: WorkflowsTransaction = {
  workflow,
  workflowVersion,
  workflowSchedule: {
    upsert: vi.fn<WorkflowScheduleDelegate["upsert"]>(),
    deleteMany: vi.fn<WorkflowScheduleDelegate["deleteMany"]>(),
    count: vi.fn<WorkflowScheduleDelegate["count"]>(),
  },
  workflowRun: { findFirst: vi.fn<WorkflowScheduleRunDelegate["findFirst"]>(() => Promise.resolve(null)) },
  $executeRaw: vi.fn<WorkflowsTransaction["$executeRaw"]>(),
  $queryRaw: () => {
    throw new Error("Unexpected raw query in the mocked transaction");
  },
};
const prisma: WorkflowsDb = {
  workflow,
  workflowVersion,
  workflowRun,
  workflowSample: {
    findUnique: vi.fn<WorkflowSampleDelegate["findUnique"]>(),
    upsert: vi.fn<WorkflowSampleDelegate["upsert"]>(),
  },
  $transaction: (fn) => fn(transaction),
};

// The workspace's kits (ADR 0097): the default and one more are available there, a third is not.
export const DEFAULT_KIT = "clkitdefault0000000000001";
export const UNAVAILABLE_KIT = "clkitunavailable000000003";
export const getWorkspaceDefaultBrandKitId = vi.fn<WorkflowBrandKitStore["getWorkspaceDefaultBrandKitId"]>();
export const lockBrandKitsForUse = vi.fn<WorkflowBrandKitStore["lockBrandKitsForUse"]>();
export const service = createWorkflowsService({
  prisma,
  webhookTokens: { issue: () => ({ hash: "hash", encrypted: "encrypted" }), reveal: () => "token" },
  brandKits: { getWorkspaceDefaultBrandKitId, lockBrandKitsForUse },
});

beforeEach(() => {
  vi.clearAllMocks();
  getWorkspaceDefaultBrandKitId.mockResolvedValue(DEFAULT_KIT);
  lockBrandKitsForUse.mockImplementation((_tx, { brandKitIds }) =>
    Promise.resolve(new Set(brandKitIds.filter((brandKitId) => brandKitId !== UNAVAILABLE_KIT)))
  );
});
