import { NOW, SCOPE, makeTx, storage, urls } from "./__mocks__/enqueue-setup";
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
  enqueueWorkspaceDeletionCleanups,
} from "./enqueue";

describe("enqueueResponsesDeletionCleanups for a survey reset", () => {
  const RESET_SCOPE = { organizationId: "clorg", workspaceId: "clwsp" };

  test("splits a large reset's rows across inserts under the bind-parameter limit, draining every file row", async () => {
    const tx = makeTx(["dir-a"]);
    const rowCount = DELETION_CLEANUPS_PER_INSERT + 1;
    const responseIds = Array.from(
      { length: rowCount * HUB_RESPONSE_IDS_PER_CLEANUP },
      (_, index) => `r${index}`
    );
    const fileUrls = urls(rowCount * STORAGE_CLEANUP_CHUNK_SIZE);

    const { drainNowIds } = await enqueueResponsesDeletionCleanups(tx as never, {
      ...RESET_SCOPE,
      surveys: [{ surveyId: "clsrv", responseIds, fileUrls }],
    });

    const fileInserts = tx.deletionCleanup.createManyAndReturn.mock.calls.map(
      ([{ data }]) => data as { fileKeys: string[] }[]
    );
    expect(fileInserts.map((rows) => rows.length)).toEqual([DELETION_CLEANUPS_PER_INSERT, 1]);
    expect(fileInserts.flat().flatMap((row) => row.fileKeys)).toEqual(fileUrls);
    expect(drainNowIds).toHaveLength(rowCount);

    const hubInserts = tx.deletionCleanup.createMany.mock.calls.map(
      ([{ data }]) => data as { responseIds: string[] }[]
    );
    expect(hubInserts.map((rows) => rows.length)).toEqual([DELETION_CLEANUPS_PER_INSERT, 1]);
    expect(hubInserts.flat().flatMap((row) => row.responseIds)).toEqual(responseIds);
  });
});

describe("enqueueWorkspaceDeletionCleanups", () => {
  const workspaceScope = { organizationId: "clorg", workspaceId: "clwsp" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  test("queues one hubSurvey row per survey, due after the settle", async () => {
    const tx = makeTx(["dir-a", "dir-b"]);

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...workspaceScope, surveyIds: ["s1", "s2"] });

    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledWith({
      where: { organizationId: "clorg" },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const settledAt = new Date(NOW.getTime() + CLEANUP_SETTLE_MS);
    expect(tx.deletionCleanup.createMany).toHaveBeenCalledWith({
      data: [
        {
          ...workspaceScope,
          surveyId: "s1",
          kind: "hubSurvey",
          tenantIds: ["dir-a", "dir-b"],
          nextAttemptAt: settledAt,
        },
        {
          ...workspaceScope,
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

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...workspaceScope, surveyIds });

    expect(tx.deletionCleanup.createMany).toHaveBeenCalledTimes(2);
    expect(tx.deletionCleanup.createMany.mock.calls[0][0].data).toHaveLength(DELETION_CLEANUPS_PER_INSERT);
    expect(tx.deletionCleanup.createMany.mock.calls[1][0].data).toEqual([
      expect.objectContaining({
        ...workspaceScope,
        surveyId: surveyIds.at(-1),
        kind: "hubSurvey",
        tenantIds: ["dir-a"],
        nextAttemptAt: settledAt,
      }),
    ]);
  });

  test("queues nothing for a workspace without surveys or an organisation without feedback directories", async () => {
    const tx = makeTx(["dir-a"]);

    await enqueueWorkspaceDeletionCleanups(tx as never, { ...workspaceScope, surveyIds: [] });
    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();

    const noTenants = makeTx([]);
    await enqueueWorkspaceDeletionCleanups(noTenants as never, { ...workspaceScope, surveyIds: ["s1"] });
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
    tx.deletionCleanup.deleteMany.mockImplementation(() => {
      order.push("cancel");
      return Promise.resolve({ count: 1 });
    });
    tx.deletionCleanup.createManyAndReturn.mockImplementation(() => {
      order.push("insert");
      return Promise.resolve([{ id: "cln-1" }, { id: "cln-2" }]);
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
