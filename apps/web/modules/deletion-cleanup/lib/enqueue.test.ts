import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLEANUP_SETTLE_MS,
  DELETION_CLEANUPS_PER_INSERT,
  HUB_RESPONSE_IDS_PER_CLEANUP,
  STORAGE_CLEANUP_CHUNK_SIZE,
} from "./constants";
import {
  enqueueOrganizationDeletionCleanups,
  enqueueResponseFilesDeletionCleanup,
  enqueueResponseOutcomeCleanups,
  enqueueResponsesDeletionCleanups,
  enqueueSurveyDeletionCleanups,
  enqueueSurveyResponsesHubCleanups,
  enqueueWorkspaceDeletionCleanups,
} from "./enqueue";

vi.mock("server-only", () => ({}));
const storage = vi.hoisted(() => ({ configured: true, auditConfigured: false }));
vi.mock("@/lib/constants", () => ({
  get IS_STORAGE_CONFIGURED() {
    return storage.configured;
  },
  get EMAIL_SEND_AUDIT_BUCKET() {
    return storage.auditConfigured ? "private-audit-bucket" : undefined;
  },
}));

/**
 * Enqueueing against a real database (rows committed with the delete, rolled back with it, drained in
 * order) is proven in `deletion-cleanup.integration.test.ts`. These pin which rows each delete queues,
 * and which of them are drained straight after commit.
 */
const NOW = new Date("2030-01-10T00:00:00.000Z");
const SCOPE = { organizationId: "clorg", workspaceId: "clwsp", surveyId: "clsrv" };

const makeTx = (tenantIds: string[]) => {
  let next = 0;
  return {
    feedbackDirectory: { findMany: vi.fn().mockResolvedValue(tenantIds.map((id) => ({ id }))) },
    outboundEmailAudit: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    deletionCleanup: {
      createManyAndReturn: vi.fn(async ({ data }: { data: unknown[] }) =>
        data.map(() => ({ id: `cln-${++next}` }))
      ),
      createMany: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
};

const urls = (count: number) => Array.from({ length: count }, (_, index) => `https://files/${index}`);

describe("enqueueSurveyDeletionCleanups", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    storage.auditConfigured = false;
  });

  test("marks survey audit records for erasure in the deletion transaction", async () => {
    storage.auditConfigured = true;
    const tx = makeTx([]);
    await enqueueSurveyDeletionCleanups(tx as never, { ...SCOPE, fileUrls: [] });
    expect(tx.outboundEmailAudit.updateMany).toHaveBeenCalledWith({
      where: { surveyId: SCOPE.surveyId },
      data: { erasureRequestedAt: NOW },
    });
  });

  test("drains the folder and flat-key files now, then sweeps the folder and the Hub once uploads have settled", async () => {
    const tx = makeTx(["dir-a", "dir-b"]);
    const fileUrls = urls(STORAGE_CLEANUP_CHUNK_SIZE + 1);

    await expect(enqueueSurveyDeletionCleanups(tx as never, { ...SCOPE, fileUrls })).resolves.toEqual({
      drainNowIds: ["cln-1", "cln-2", "cln-3"],
    });

    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledWith({
      where: { organizationId: "clorg" },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { ...SCOPE, kind: "storageSurveyFolder" },
        { ...SCOPE, kind: "storageFiles", fileKeys: fileUrls.slice(0, STORAGE_CLEANUP_CHUNK_SIZE) },
        { ...SCOPE, kind: "storageFiles", fileKeys: fileUrls.slice(STORAGE_CLEANUP_CHUNK_SIZE) },
      ],
      select: { id: true },
    });
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        { ...SCOPE, kind: "storageSurveyFolder", nextAttemptAt: settledAt },
        { ...SCOPE, kind: "hubSurvey", tenantIds: ["dir-a", "dir-b"], nextAttemptAt: settledAt },
      ],
    });
  });

  test("without file storage, queues only the Hub cleanup: a storage row could never succeed", async () => {
    storage.configured = false;
    try {
      const tx = makeTx(["dir-a"]);

      await expect(
        enqueueSurveyDeletionCleanups(tx as never, { ...SCOPE, fileUrls: urls(2) })
      ).resolves.toEqual({ drainNowIds: [] });

      expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
      expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ kind: "hubSurvey", tenantIds: ["dir-a"] }),
      ]);
    } finally {
      storage.configured = true;
    }
  });

  test("queues no Hub cleanup for an organisation with no feedback directory", async () => {
    const tx = makeTx([]);

    await enqueueSurveyDeletionCleanups(tx as never, { ...SCOPE, fileUrls: [] });

    expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ kind: "storageSurveyFolder" }),
    ]);
  });
});

describe("enqueueResponsesDeletionCleanups", () => {
  const WORKSPACE = { organizationId: "clorg", workspaceId: "clwsp" };
  const deleted = (surveyId: string, responseIds: string[], fileUrls: string[] = []) => ({
    surveyId,
    responseIds,
    fileUrls,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    storage.auditConfigured = false;
  });

  test("queues nothing when no response was deleted", async () => {
    const tx = makeTx(["dir-a"]);

    await expect(
      enqueueResponsesDeletionCleanups(tx as never, {
        ...WORKSPACE,
        surveys: [deleted("clsrv", [], urls(1))],
      })
    ).resolves.toEqual({ drainNowIds: [] });
    await expect(
      enqueueResponsesDeletionCleanups(tx as never, { ...WORKSPACE, surveys: [] })
    ).resolves.toEqual({ drainNowIds: [] });
    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("leaves email-audit erasure to the caller rather than repeating a weaker update", async () => {
    storage.auditConfigured = true;
    const tx = makeTx([]);
    await enqueueResponsesDeletionCleanups(tx as never, {
      ...WORKSPACE,
      surveys: [deleted("survey-1", ["response-1", "response-2"])],
    });
    expect(tx.outboundEmailAudit.updateMany).not.toHaveBeenCalled();
  });

  test("drains the responses' files now, and their Hub records once anything on its way has landed", async () => {
    const tx = makeTx(["dir-a"]);

    await expect(
      enqueueResponsesDeletionCleanups(tx as never, {
        ...WORKSPACE,
        surveys: [deleted("clsrv", ["r1", "r2"], urls(1))],
      })
    ).resolves.toEqual({ drainNowIds: ["cln-1"] });

    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledWith({
      data: [{ ...SCOPE, kind: "storageFiles", fileKeys: urls(1) }],
      select: { id: true },
    });
    // A response deleted just after it was submitted can still have its record on the way to the Hub.
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        {
          ...SCOPE,
          kind: "hubResponses",
          tenantIds: ["dir-a"],
          responseIds: ["r1", "r2"],
          nextAttemptAt: new Date(NOW.getTime() + CLEANUP_SETTLE_MS),
        },
      ],
    });
  });

  test("queues each survey's responses under that survey, reading the Hub tenants once", async () => {
    const tx = makeTx(["dir-a"]);

    await enqueueResponsesDeletionCleanups(tx as never, {
      ...WORKSPACE,
      surveys: [deleted("s1", ["r1"], urls(1)), deleted("s2", ["r2", "r3"])],
    });

    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledTimes(1);
    expect(tx.deletionCleanup.createManyAndReturn.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ surveyId: "s1", kind: "storageFiles" }),
    ]);
    expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ surveyId: "s1", kind: "hubResponses", responseIds: ["r1"] }),
      expect.objectContaining({ surveyId: "s2", kind: "hubResponses", responseIds: ["r2", "r3"] }),
    ]);
  });

  test("chunks each survey's response ids at the Hub's 100-value filter limit", async () => {
    const tx = makeTx(["dir-a"]);
    const responseIds = Array.from(
      { length: HUB_RESPONSE_IDS_PER_CLEANUP * 2 + 1 },
      (_, index) => `r${index}`
    );

    await enqueueResponsesDeletionCleanups(tx as never, {
      ...WORKSPACE,
      surveys: [deleted("clsrv", responseIds)],
    });

    expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({
        kind: "hubResponses",
        responseIds: responseIds.slice(0, 100),
      }),
      expect.objectContaining({
        kind: "hubResponses",
        responseIds: responseIds.slice(100, 200),
      }),
      expect.objectContaining({ kind: "hubResponses", responseIds: responseIds.slice(200) }),
    ]);
  });

  test("without file storage, queues the responses' Hub cleanup but none for their files", async () => {
    storage.configured = false;
    try {
      const tx = makeTx(["dir-a"]);

      await enqueueResponsesDeletionCleanups(tx as never, {
        ...WORKSPACE,
        surveys: [deleted("s1", ["r1"], urls(1))],
      });

      expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
      expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ surveyId: "s1", kind: "hubResponses" }),
      ]);
    } finally {
      storage.configured = true;
    }
  });

  test("writes neither kind of row it has nothing for", async () => {
    const tx = makeTx([]);

    await expect(
      enqueueResponsesDeletionCleanups(tx as never, { ...WORKSPACE, surveys: [deleted("clsrv", ["r1"])] })
    ).resolves.toEqual({ drainNowIds: [] });
    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
  });
});

describe("enqueueSurveyResponsesHubCleanups", () => {
  const SCOPE = { organizationId: "clorg", workspaceId: "clwsp", surveyId: "clsrv" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  test("queues one row per 100 ids with the caller's tenants, due one settle period later", async () => {
    const tx = makeTx(["dir-a", "dir-b"]);
    const responseIds = Array.from({ length: 205 }, (_, index) => `r${index}`);
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);

    await enqueueSurveyResponsesHubCleanups(tx as never, {
      ...SCOPE,
      responseIds,
      tenantIds: ["dir-a", "dir-b"],
    });

    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        {
          ...SCOPE,
          kind: "hubResponses",
          tenantIds: ["dir-a", "dir-b"],
          responseIds: responseIds.slice(0, 100),
          nextAttemptAt: settledAt,
        },
        {
          ...SCOPE,
          kind: "hubResponses",
          tenantIds: ["dir-a", "dir-b"],
          responseIds: responseIds.slice(100, 200),
          nextAttemptAt: settledAt,
        },
        {
          ...SCOPE,
          kind: "hubResponses",
          tenantIds: ["dir-a", "dir-b"],
          responseIds: responseIds.slice(200),
          nextAttemptAt: settledAt,
        },
      ],
    });
    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("splits a large reset's rows across inserts under the bind-parameter limit", async () => {
    const tx = makeTx(["dir-a"]);
    const responseIds = Array.from(
      { length: (DELETION_CLEANUPS_PER_INSERT + 1) * HUB_RESPONSE_IDS_PER_CLEANUP },
      (_, index) => `r${index}`
    );

    await enqueueSurveyResponsesHubCleanups(tx as never, { ...SCOPE, responseIds, tenantIds: ["dir-a"] });

    const inserts = tx.deletionCleanup.createMany.mock.calls.map(
      ([{ data }]) => data as { responseIds: string[] }[]
    );
    expect(inserts.map((rows) => rows.length)).toEqual([DELETION_CLEANUPS_PER_INSERT, 1]);
    expect(inserts.flat().flatMap((row) => row.responseIds)).toEqual(responseIds);
  });

  test("queues nothing for no response ids or no feedback directory", async () => {
    const tx = makeTx(["dir-a"]);

    await enqueueSurveyResponsesHubCleanups(tx as never, { ...SCOPE, responseIds: [], tenantIds: ["dir-a"] });
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();

    await enqueueSurveyResponsesHubCleanups(tx as never, { ...SCOPE, responseIds: ["r1"], tenantIds: [] });
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
  });
});

describe("enqueueWorkspaceDeletionCleanups", () => {
  const SCOPE = { organizationId: "clorg", workspaceId: "clwsp" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  test("queues one hubSurvey row per survey, due after the settle", async () => {
    const tx = makeTx(["dir-a", "dir-b"]);

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...SCOPE, surveyIds: ["s1", "s2"] });

    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledWith({
      where: { organizationId: "clorg" },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        {
          ...SCOPE,
          surveyId: "s1",
          kind: "hubSurvey",
          tenantIds: ["dir-a", "dir-b"],
          nextAttemptAt: settledAt,
        },
        {
          ...SCOPE,
          surveyId: "s2",
          kind: "hubSurvey",
          tenantIds: ["dir-a", "dir-b"],
          nextAttemptAt: settledAt,
        },
      ],
    });
    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("chunks survey ids so a workspace with thousands of surveys stays under the bind-parameter limit", async () => {
    const tx = makeTx(["dir-a"]);
    const surveyIds = Array.from({ length: DELETION_CLEANUPS_PER_INSERT + 1 }, (_, index) => `s${index}`);
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...SCOPE, surveyIds });

    expect(tx.deletionCleanup.createMany).toHaveBeenCalledTimes(2);
    expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toHaveLength(DELETION_CLEANUPS_PER_INSERT);
    expect(tx.deletionCleanup.createMany.mock.calls[1][0].data).toEqual([
      expect.objectContaining({
        ...SCOPE,
        surveyId: surveyIds.at(-1),
        kind: "hubSurvey",
        tenantIds: ["dir-a"],
        nextAttemptAt: settledAt,
      }),
    ]);
  });

  test("queues nothing for a workspace without surveys or an organisation without feedback directories", async () => {
    const tx = makeTx(["dir-a"]);

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...SCOPE, surveyIds: [] });
    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();

    const noTenants = makeTx([]);
    await enqueueWorkspaceDeletionCleanups(noTenants as never, { ...SCOPE, surveyIds: ["s1"] });
    expect(noTenants.deletionCleanup.createMany).not.toHaveBeenCalled();
  });
});

describe("enqueueResponseOutcomeCleanups", () => {
  const changes = [
    { id: "r1", surveyId: "s1" },
    { id: "r2", surveyId: "s2" },
  ];

  test("queues one row per changed response, due now, and returns them to drain straight after commit", async () => {
    const tx = makeTx(["dir-a", "dir-b"]);

    await expect(
      enqueueResponseOutcomeCleanups(tx as never, { organizationId: "clorg", workspaceId: "clwsp", changes })
    ).resolves.toEqual({ drainNowIds: ["cln-1", "cln-2"] });

    // The whole batch costs one directory read and one insert, not one of each per response.
    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledTimes(1);
    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        {
          organizationId: "clorg",
          workspaceId: "clwsp",
          surveyId: "s1",
          kind: "hubResponseOutcome",
          tenantIds: ["dir-a", "dir-b"],
          responseIds: ["r1"],
        },
        {
          organizationId: "clorg",
          workspaceId: "clwsp",
          surveyId: "s2",
          kind: "hubResponseOutcome",
          tenantIds: ["dir-a", "dir-b"],
          responseIds: ["r2"],
        },
      ],
      select: { id: true },
    });
  });

  test("cancels what is still pending for those responses first, so a restore cannot be undone by an older row", async () => {
    const tx = makeTx(["dir-a"]);
    const order: string[] = [];
    tx.deletionCleanup.deleteMany.mockImplementation(async () => {
      order.push("cancel");
      return { count: 1 };
    });
    tx.deletionCleanup.createManyAndReturn.mockImplementation(async () => {
      order.push("insert");
      return [{ id: "cln-1" }, { id: "cln-2" }];
    });

    await enqueueResponseOutcomeCleanups(tx as never, {
      organizationId: "clorg",
      workspaceId: "clwsp",
      changes,
    });

    expect(tx.deletionCleanup.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.deletionCleanup.deleteMany).toHaveBeenCalledWith({
      where: { kind: "hubResponseOutcome", workspaceId: "clwsp", responseIds: { hasSome: ["r1", "r2"] } },
    });
    expect(order).toEqual(["cancel", "insert"]);
  });

  test("queues nothing for an organisation without a feedback directory: no record can exist", async () => {
    const tx = makeTx([]);

    await expect(
      enqueueResponseOutcomeCleanups(tx as never, { organizationId: "clorg", workspaceId: "clwsp", changes })
    ).resolves.toEqual({ drainNowIds: [] });

    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("does nothing for no changes", async () => {
    const tx = makeTx(["dir-a"]);

    await expect(
      enqueueResponseOutcomeCleanups(tx as never, {
        organizationId: "clorg",
        workspaceId: "clwsp",
        changes: [],
      })
    ).resolves.toEqual({ drainNowIds: [] });

    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();
  });
});

describe("enqueueResponseFilesDeletionCleanup", () => {
  test("queues only the files, in chunks, and no Hub or folder cleanup: the response stays", async () => {
    const tx = makeTx(["dir-a"]);
    const fileUrls = urls(STORAGE_CLEANUP_CHUNK_SIZE + 1);

    await enqueueResponseFilesDeletionCleanup(tx as never, { ...SCOPE, fileUrls });

    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { ...SCOPE, kind: "storageFiles", fileKeys: fileUrls.slice(0, STORAGE_CLEANUP_CHUNK_SIZE) },
        { ...SCOPE, kind: "storageFiles", fileKeys: fileUrls.slice(STORAGE_CLEANUP_CHUNK_SIZE) },
      ],
      select: { id: true },
    });
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();
  });

  test("queues nothing for no files", async () => {
    const tx = makeTx([]);

    await enqueueResponseFilesDeletionCleanup(tx as never, { ...SCOPE, fileUrls: [] });

    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("queues nothing without file storage: a storage row could never succeed", async () => {
    storage.configured = false;
    try {
      const tx = makeTx([]);

      await enqueueResponseFilesDeletionCleanup(tx as never, { ...SCOPE, fileUrls: urls(1) });

      expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
    } finally {
      storage.configured = true;
    }
  });
});

describe("enqueueOrganizationDeletionCleanups", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("purges each tenant now, and sweeps it once more after anything on its way to the Hub has landed", async () => {
    const tx = makeTx([]);

    const result = await enqueueOrganizationDeletionCleanups(tx as never, {
      organizationId: "clorg",
      tenantIds: ["dir-a", "dir-b"],
    });

    expect(tx.deletionCleanup.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { organizationId: "clorg", kind: "hubTenant", tenantIds: ["dir-a"] },
        { organizationId: "clorg", kind: "hubTenant", tenantIds: ["dir-b"] },
      ],
      select: { id: true },
    });
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        { organizationId: "clorg", kind: "hubTenant", tenantIds: ["dir-a"], nextAttemptAt: settledAt },
        { organizationId: "clorg", kind: "hubTenant", tenantIds: ["dir-b"], nextAttemptAt: settledAt },
      ],
    });
    expect(result).toEqual({ drainNowIds: ["cln-1", "cln-2"] });
  });

  test("queues nothing for an organisation without a feedback directory", async () => {
    const tx = makeTx([]);

    await expect(
      enqueueOrganizationDeletionCleanups(tx as never, { organizationId: "clorg", tenantIds: [] })
    ).resolves.toEqual({ drainNowIds: [] });

    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
  });
});
