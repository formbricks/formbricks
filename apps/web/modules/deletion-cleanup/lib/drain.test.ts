import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { deleteHubTenantData } from "@/modules/hub/service";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { deleteResponseFileUrls } from "@/modules/storage/lib/delete-response-files";
import { deleteSurveyUploadFolder } from "@/modules/storage/service";
import {
  CLEANUP_SETTLE_MS,
  DELETION_CLEANUP_LEASE_SECONDS,
  DELETION_CLEANUP_RUN_BUDGET_MS,
  getDeletionCleanupRetryDelayMs,
} from "./constants";
import { drainDeletionCleanups } from "./drain";
import { type THubCleanupResult, deleteHubRecords } from "./hub-cleanup";
import { reconcileResponseOutcomes } from "./hub-outcome";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/modules/storage/lib/delete-response-files", () => ({ deleteResponseFileUrls: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({ deleteSurveyUploadFolder: vi.fn() }));
vi.mock("@/modules/hub/service", () => ({ deleteHubTenantData: vi.fn() }));
vi.mock("./hub-outcome", () => ({ reconcileResponseOutcomes: vi.fn() }));
vi.mock("./hub-cleanup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hub-cleanup")>()),
  deleteHubRecords: vi.fn(),
}));

/**
 * The drain against a real database (rows claimed with `SKIP LOCKED`, narrowed to given ids, a
 * lease-fenced finish, budgets releasing the rest, a storage failure keeping only the failed keys, the
 * Hub filter) is proven in `deletion-cleanup.integration.test.ts`. These pin how each kind of row is
 * judged and rescheduled.
 */

const NOW = new Date("2030-01-10T00:00:00.000Z");
const LEASE_UNTIL = new Date(NOW.getTime() + DELETION_CLEANUP_LEASE_SECONDS * 1000);

type TKind =
  | "hubSurvey"
  | "hubResponses"
  | "hubResponseOutcome"
  | "hubTenant"
  | "storageSurveyFolder"
  | "storageFiles"
  | "somethingNew";
const row = (id: string, kind: TKind, overrides: Record<string, unknown> = {}) => ({
  id,
  kind,
  organizationId: "clorg",
  workspaceId: "clwsp",
  surveyId: "clsrv",
  tenantIds: ["dir-a"],
  responseIds: ["r1", "r2"],
  fileKeys: ["k1", "k2", "k3"],
  attempts: 2,
  leaseUntil: LEASE_UNTIL,
  ...overrides,
});

/** The queue hands out these rows on the first claim, and nothing after. */
const queue = (...rows: ReturnType<typeof row>[]) =>
  vi
    .mocked(prisma.$queryRaw)
    .mockResolvedValueOnce(rows)
    .mockResolvedValue([] as never);

const leased = (id: string) => ({ id, nextAttemptAt: LEASE_UNTIL });
const updates = () => vi.mocked(prisma.deletionCleanup.updateMany).mock.calls.map(([args]) => args);

describe("drainDeletionCleanups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.response.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.deletionCleanup.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.deletionCleanup.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(deleteSurveyUploadFolder).mockResolvedValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("does nothing for an empty list of rows to drain", async () => {
    await expect(drainDeletionCleanups({ ids: [] })).resolves.toEqual({ done: 0, again: 0, failed: 0 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test("claims until the queue is empty, and finishes a row only while it holds the lease", async () => {
    queue(row("c1", "storageSurveyFolder"));

    await expect(drainDeletionCleanups({ ids: ["c1"] })).resolves.toEqual({ done: 1, again: 0, failed: 0 });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(deleteSurveyUploadFolder).toHaveBeenCalledWith({ workspaceId: "clwsp", surveyId: "clsrv" });
    // Finished only while this drain still holds the lease.
    expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c1") });
  });

  test("never removes a live survey's folder or Hub records: the row waits with backoff instead", async () => {
    queue(row("c1", "storageSurveyFolder"), row("c2", "hubSurvey"));
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ id: "clsrv" } as never);

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 2 });

    expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
    expect(deleteHubRecords).not.toHaveBeenCalled();
    expect(updates()[0]).toEqual({
      where: leased("c1"),
      data: {
        attempts: 3,
        lastError: "surveyExists",
        nextAttemptAt: new Date(NOW.getTime() + getDeletionCleanupRetryDelayMs(3)),
      },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ cleanupId: "c1", attempts: 3, error: "surveyExists" }),
      "Deletion cleanup failed; will retry"
    );
  });

  test("waits while a response it names still exists, and otherwise cleans up just those responses", async () => {
    queue(row("c1", "hubResponses"), row("c2", "hubResponses", { responseIds: ["r9"] }));
    vi.mocked(prisma.response.findFirst)
      .mockResolvedValueOnce({ id: "r1" } as never)
      .mockResolvedValueOnce(null);
    vi.mocked(deleteHubRecords).mockResolvedValue({ status: "clean" });

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 1 });

    expect(prisma.response.findFirst).toHaveBeenCalledWith({
      where: { id: { in: ["r1", "r2"] } },
      select: { id: true },
    });
    expect(updates()[0].data).toMatchObject({ lastError: "responseExists" });
    expect(deleteHubRecords).toHaveBeenCalledTimes(1);
    expect(deleteHubRecords).toHaveBeenCalledWith(
      { tenantIds: ["dir-a"], surveyId: "clsrv", responseIds: ["r9"] },
      expect.objectContaining({ remaining: expect.any(Number) })
    );
  });

  test.each<[string, THubCleanupResult, Record<string, unknown>]>([
    [
      "looks once more after the settle time when it deleted records",
      { status: "deleted", count: 3 },
      { attempts: 0, lastError: null, nextAttemptAt: new Date(NOW.getTime() + CLEANUP_SETTLE_MS) },
    ],
    [
      "is due again at once when the budget ran out mid-row",
      { status: "budget", count: 3 },
      { attempts: 0, lastError: null, nextAttemptAt: NOW },
    ],
    [
      "backs off when the Hub call failed",
      { status: "failed", error: "hub500" },
      {
        attempts: 3,
        lastError: "hub500",
        nextAttemptAt: new Date(NOW.getTime() + getDeletionCleanupRetryDelayMs(3)),
      },
    ],
  ])("a whole-survey Hub cleanup %s", async (_case, result, data) => {
    queue(row("c1", "hubSurvey"));
    vi.mocked(deleteHubRecords).mockResolvedValue(result);

    await drainDeletionCleanups();

    expect(deleteHubRecords).toHaveBeenCalledWith(
      { tenantIds: ["dir-a"], surveyId: "clsrv" },
      expect.anything()
    );
    expect(updates()).toEqual([{ where: leased("c1"), data }]);
  });

  test("waits quietly for a Hub that isn't configured", async () => {
    queue(row("c1", "hubSurvey"));
    vi.mocked(deleteHubRecords).mockResolvedValue({ status: "failed", error: "hubNotConfigured" });

    await drainDeletionCleanups();

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ error: "hubNotConfigured" }),
      "Deletion cleanup failed; will retry"
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("keeps only the files storage failed to delete, for the retry", async () => {
    queue(row("c1", "storageFiles"), row("c2", "storageFiles", { fileKeys: ["k9"] }));
    vi.mocked(deleteResponseFileUrls)
      .mockResolvedValueOnce({ failed: ["k2"] })
      .mockResolvedValueOnce({ failed: [] });

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 1 });

    expect(deleteResponseFileUrls).toHaveBeenCalledWith(["k1", "k2", "k3"], "clwsp");
    expect(updates()[0].data).toMatchObject({ lastError: "storage", fileKeys: ["k2"] });
    expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c2") });
  });

  test("backs off a folder storage failed to delete, an unknown kind, and a row that threw", async () => {
    queue(row("c1", "storageSurveyFolder"), row("c2", "somethingNew"), row("c3", "storageSurveyFolder"));
    vi.mocked(deleteSurveyUploadFolder)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("socket hang up"));

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 3 });

    expect(updates().map(({ data }) => data.lastError)).toEqual(["storage", "unknownKind", "error"]);
    expect(updates()[0].data).not.toHaveProperty("fileKeys");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ cleanupId: "c3", kind: "storageSurveyFolder" }),
      "Deletion cleanup threw"
    );
  });

  test("leaves a row it lost the lease on to the newer claim", async () => {
    queue(row("c1", "storageSurveyFolder"));
    vi.mocked(prisma.deletionCleanup.deleteMany).mockResolvedValue({ count: 0 });

    await drainDeletionCleanups();

    expect(logger.warn).toHaveBeenCalledWith(
      { cleanupId: "c1", kind: "storageSurveyFolder" },
      "Deletion cleanup lease lost; left to the newer claim"
    );
  });

  test("hands the rest of its claim straight back once the Hub call budget is spent", async () => {
    queue(row("c1", "hubSurvey"), row("c2", "hubSurvey"), row("c3", "storageFiles"));
    vi.mocked(deleteHubRecords).mockImplementation((_target, budget) => {
      budget.remaining = 0;
      return Promise.resolve({ status: "budget", count: 100 });
    });

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 1, failed: 0 });

    expect(deleteHubRecords).toHaveBeenCalledTimes(1);
    expect(updates().at(-1)).toEqual({
      where: { OR: [leased("c2"), leased("c3")] },
      data: { nextAttemptAt: NOW },
    });
    // It stops rather than claiming again.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test("hands the rest back, and claims no more, once its time is up", async () => {
    queue(row("c1", "storageSurveyFolder"), row("c2", "storageSurveyFolder"));
    vi.mocked(deleteSurveyUploadFolder).mockImplementation(() => {
      vi.advanceTimersByTime(DELETION_CLEANUP_RUN_BUDGET_MS);
      return Promise.resolve(true);
    });

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 0 });

    const after = new Date(NOW.getTime() + DELETION_CLEANUP_RUN_BUDGET_MS);
    expect(updates()).toEqual([{ where: { OR: [leased("c2")] }, data: { nextAttemptAt: after } }]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
  describe("hubResponseOutcome rows", () => {
    const outcomeRow = (id: string, responseId: string) =>
      row(id, "hubResponseOutcome", { responseIds: [responseId] });

    test("are reconciled together, once, and each row is finished by its own result", async () => {
      queue(outcomeRow("c1", "r1"), outcomeRow("c2", "r2"), outcomeRow("c3", "r3"));
      vi.mocked(reconcileResponseOutcomes).mockResolvedValue(
        new Map([
          ["c1", { status: "done" }],
          ["c2", { status: "again", delayMs: CLEANUP_SETTLE_MS }],
          ["c3", { status: "failed", error: "hubList:503" }],
        ])
      );

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 1, failed: 1 });

      expect(reconcileResponseOutcomes).toHaveBeenCalledTimes(1);
      expect(vi.mocked(reconcileResponseOutcomes).mock.calls[0][0].map((r) => r.id)).toEqual([
        "c1",
        "c2",
        "c3",
      ]);
      // A live response is the expected case: the "response still exists" wait of the delete kinds is not applied.
      expect(prisma.response.findFirst).not.toHaveBeenCalled();
      expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c1") });
      expect(updates()).toEqual([
        {
          where: leased("c2"),
          data: { attempts: 0, lastError: null, nextAttemptAt: new Date(NOW.getTime() + CLEANUP_SETTLE_MS) },
        },
        {
          where: leased("c3"),
          data: {
            attempts: 3,
            lastError: "hubList:503",
            nextAttemptAt: new Date(NOW.getTime() + getDeletionCleanupRetryDelayMs(3)),
          },
        },
      ]);
    });

    test("a reconcile that throws fails those rows with backoff and never the drain", async () => {
      queue(outcomeRow("c1", "r1"), row("c2", "storageSurveyFolder"));
      vi.mocked(reconcileResponseOutcomes).mockRejectedValue(new Error("db down"));

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 1 });

      expect(updates()[0].data).toMatchObject({ lastError: "error" });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ cleanupId: "c1", kind: "hubResponseOutcome" }),
        "Deletion cleanup threw"
      );
    });

    test("a reconcile that overruns the run's time still finishes the rows it settled; only the rest is handed back", async () => {
      queue(outcomeRow("c1", "r1"), outcomeRow("c2", "r2"), row("c3", "storageSurveyFolder"));
      vi.mocked(reconcileResponseOutcomes).mockImplementation(() => {
        vi.advanceTimersByTime(DELETION_CLEANUP_RUN_BUDGET_MS);
        return Promise.resolve(
          new Map([
            ["c1", { status: "done" }],
            ["c2", { status: "failed", error: "hubList:503" }],
          ])
        );
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 1 });

      const after = new Date(NOW.getTime() + DELETION_CLEANUP_RUN_BUDGET_MS);
      expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c1") });
      expect(updates()).toEqual([
        {
          where: leased("c2"),
          data: {
            attempts: 3,
            lastError: "hubList:503",
            nextAttemptAt: new Date(after.getTime() + getDeletionCleanupRetryDelayMs(3)),
          },
        },
        { where: { OR: [leased("c3")] }, data: { nextAttemptAt: after } },
      ]);
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
    });

    test("wait for the next run, untouched, when the Hub call budget is already spent", async () => {
      // The first claim spends the budget; the second holds the outcome row.
      vi.mocked(prisma.$queryRaw)
        .mockResolvedValueOnce([row("c0", "hubSurvey")] as never)
        .mockResolvedValueOnce([outcomeRow("c1", "r1")] as never)
        .mockResolvedValue([] as never);
      vi.mocked(deleteHubRecords).mockImplementation((_target, budget) => {
        budget.remaining = 0;
        return Promise.resolve({ status: "budget", count: 100 });
      });

      await drainDeletionCleanups();

      expect(reconcileResponseOutcomes).not.toHaveBeenCalled();
      expect(updates().at(-1)).toEqual({ where: { OR: [leased("c1")] }, data: { nextAttemptAt: NOW } });
    });
  });
  describe("hubTenant rows", () => {
    // What an organisation delete queues: one row per feedback directory, with no workspace or survey.
    const tenantRow = (id: string, tenantId: string) =>
      row(id, "hubTenant", {
        workspaceId: null,
        surveyId: null,
        tenantIds: [tenantId],
        responseIds: [],
        fileKeys: [],
      });
    const purged = { deletedFeedbackRecords: 4, deletedEmbeddings: 4, deletedWebhooks: 1 };

    test("purge the whole tenant on the Hub and are done once it succeeds", async () => {
      queue(tenantRow("c1", "dir-a"), tenantRow("c2", "dir-b"));
      vi.mocked(deleteHubTenantData).mockResolvedValue({ data: purged, error: null });

      await expect(drainDeletionCleanups({ ids: ["c1", "c2"] })).resolves.toEqual({
        done: 2,
        again: 0,
        failed: 0,
      });

      expect(vi.mocked(deleteHubTenantData).mock.calls).toEqual([["dir-a"], ["dir-b"]]);
      // The organisation, its surveys and responses are gone: there is nothing to wait for.
      expect(prisma.survey.findUnique).not.toHaveBeenCalled();
      expect(deleteHubRecords).not.toHaveBeenCalled();
      expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c1") });
      expect(prisma.deletionCleanup.deleteMany).toHaveBeenCalledWith({ where: leased("c2") });
    });

    test("back off when the Hub purge fails, and are tried again rather than dropped", async () => {
      queue(tenantRow("c1", "dir-a"));
      vi.mocked(deleteHubTenantData).mockResolvedValue({
        data: null,
        error: { status: 503, message: "503 unavailable", detail: "unavailable" },
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 1 });

      expect(prisma.deletionCleanup.deleteMany).not.toHaveBeenCalled();
      expect(updates()).toEqual([
        {
          where: leased("c1"),
          data: {
            attempts: 3,
            lastError: "hubTenant:503",
            nextAttemptAt: new Date(NOW.getTime() + getDeletionCleanupRetryDelayMs(3)),
          },
        },
      ]);
    });

    test("a purge that throws fails the row with backoff and never the drain", async () => {
      queue(tenantRow("c1", "dir-a"), row("c2", "storageSurveyFolder"));
      vi.mocked(deleteHubTenantData).mockRejectedValue(new Error("socket hang up"));

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 1 });

      expect(updates()[0].data).toMatchObject({ lastError: "error" });
    });

    test("wait quietly for a Hub that isn't configured", async () => {
      queue(tenantRow("c1", "dir-a"));
      vi.mocked(deleteHubTenantData).mockResolvedValue({ data: null, error: { ...NO_CONFIG_ERROR } });

      await drainDeletionCleanups();

      expect(updates()[0].data).toMatchObject({ lastError: "hubNotConfigured" });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ cleanupId: "c1", error: "hubNotConfigured" }),
        "Deletion cleanup failed; will retry"
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test.each([
      ["a tenant row with no tenant", () => tenantRow("c1", "dir-a")],
      ["a survey row with no survey", () => row("c1", "hubSurvey", { surveyId: null })],
      ["a storage row with no workspace", () => row("c1", "storageSurveyFolder", { workspaceId: null })],
    ])("never act on %s, which the table's CHECK forbids", async (name, make) => {
      const bad = name.startsWith("a tenant") ? { ...make(), tenantIds: [] } : make();
      queue(bad);

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 1 });

      expect(deleteHubTenantData).not.toHaveBeenCalled();
      expect(deleteHubRecords).not.toHaveBeenCalled();
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
      expect(updates()[0].data).toMatchObject({ lastError: "invalidRow" });
    });

    test("spend the run's Hub call budget, so a large backlog is left to the next run", async () => {
      // The first claim spends the budget; the second holds the tenant row.
      vi.mocked(prisma.$queryRaw)
        .mockResolvedValueOnce([row("c0", "hubSurvey")] as never)
        .mockResolvedValueOnce([tenantRow("c1", "dir-a")] as never)
        .mockResolvedValue([] as never);
      vi.mocked(deleteHubRecords).mockImplementation((_target, budget) => {
        budget.remaining = 0;
        return Promise.resolve({ status: "budget", count: 100 });
      });

      await drainDeletionCleanups();

      expect(deleteHubTenantData).not.toHaveBeenCalled();
      expect(updates().at(-1)).toEqual({ where: { OR: [leased("c1")] }, data: { nextAttemptAt: NOW } });
    });
  });
});
