import {
  cleanupRows,
  createOrganizationAndWorkspace,
  createOtherOrganizationDirectory,
  createResponse,
  createSurvey,
  failAfterQueueingResponses,
  settledAfter,
  waitForLockWait,
} from "./__mocks__/deletion-paths-integration-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteScopedResponse } from "@/app/api/v3/responses/lib/service";
import { deleteResponse as deleteV1Response } from "@/lib/response/response-mutations";
import { deleteResponse as deleteV2Response } from "@/modules/api/v2/management/responses/[responseId]/lib/response";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { enqueueWorkspaceDeletionCleanups } from "./enqueue";

describe("deleting a workspace (real Postgres)", () => {
  test("queues one hubSurvey cleanup per survey for every feedback directory of its organisation", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    const directories = await Promise.all(
      ["Main", "Old"].map((name) =>
        prisma.feedbackDirectory.create({ data: { name, organizationId }, select: { id: true } })
      )
    );
    const otherDirectoryId = await createOtherOrganizationDirectory();
    const surveyIds = await Promise.all([createSurvey(workspaceId), createSurvey(workspaceId)]);
    const responses = await Promise.all(surveyIds.map((surveyId) => createResponse(surveyId)));

    await deleteWorkspace(workspaceId);

    expect(await prisma.survey.count({ where: { id: { in: surveyIds } } })).toBe(0);
    expect(await prisma.response.count({ where: { id: { in: responses } } })).toBe(0);
    const rows = await cleanupRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "hubSurvey",
        organizationId,
        workspaceId,
        attempts: 0,
      });
      expect(row.tenantIds).toEqual(directories.map(({ id }) => id).sort());
      expect(row.tenantIds).not.toContain(otherDirectoryId);
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(settledAfter());
    }
    const byId = (a: string | null, b: string | null) => (a ?? "").localeCompare(b ?? "");
    expect(rows.map((row) => row.surveyId).sort(byId)).toEqual([...surveyIds].sort(byId));
  });

  test("queues nothing for a workspace without surveys", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });

    await deleteWorkspace(workspaceId);

    expect(await cleanupRows()).toEqual([]);
  });

  test("queues nothing when the organisation has no feedback directory", async () => {
    const { workspaceId } = await createOrganizationAndWorkspace();
    const surveyId = await createSurvey(workspaceId);

    await deleteWorkspace(workspaceId);

    expect(await prisma.survey.findUnique({ where: { id: surveyId } })).toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });

  test("queues nothing when the delete transaction rolls back after queueing", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });
    const surveyId = await createSurvey(workspaceId);
    vi.mocked(enqueueWorkspaceDeletionCleanups).mockImplementationOnce(async (tx, input) => {
      const actual = await vi.importActual<typeof import("@/modules/deletion-cleanup/lib/enqueue")>(
        "@/modules/deletion-cleanup/lib/enqueue"
      );
      await actual.enqueueWorkspaceDeletionCleanups(tx, input);
      throw new Error("a later statement failed");
    });

    await expect(deleteWorkspace(workspaceId)).rejects.toThrow("a later statement failed");

    expect(await prisma.workspace.findUnique({ where: { id: workspaceId } })).not.toBeNull();
    expect(await prisma.survey.findUnique({ where: { id: surveyId } })).not.toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });

  test("a response submitted while the delete holds its surveys waits, then fails", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });
    const surveyId = await createSurvey(workspaceId);
    const markAudit = vi.mocked(requestEmailAuditErasureRequired).getMockImplementation();
    if (!markAudit) throw new Error("the audit mock lost its real implementation");
    let releaseDelete = () => {};
    const deleteReleased = new Promise<void>((resolve) => (releaseDelete = resolve));
    let signalHeld = () => {};
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    // Pause after the surveys are locked and before the workspace row (and its cascade) is deleted, so only
    // the survey lock can make the insert wait.
    vi.mocked(requestEmailAuditErasureRequired).mockImplementationOnce(async (...args) => {
      signalHeld();
      await deleteReleased;
      return markAudit(...args);
    });

    const deletion = deleteWorkspace(workspaceId);
    let inserted: Promise<unknown> = Promise.resolve();
    try {
      await held;
      inserted = createResponse(surveyId);
      inserted.catch(() => {});
      await waitForLockWait('"Response"');
    } finally {
      releaseDelete();
      await Promise.allSettled([deletion, inserted]);
    }

    await deletion;
    await expect(inserted).rejects.toMatchObject({ code: "P2003" });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    expect((await cleanupRows()).map((row) => [row.kind, row.surveyId])).toEqual([["hubSurvey", surveyId]]);
  });
});

describe("single response deletes (real Postgres)", () => {
  const setup = async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    const directory = await prisma.feedbackDirectory.create({
      data: { name: "Main", organizationId },
      select: { id: true },
    });
    const otherDirectoryId = await createOtherOrganizationDirectory();
    const surveyId = await createSurvey(workspaceId);
    const otherSurveyId = await createSurvey(workspaceId);
    const otherResponseId = await createResponse(otherSurveyId);
    return {
      organizationId,
      workspaceId,
      directoryId: directory.id,
      otherDirectoryId,
      surveyId,
      otherResponseId,
    };
  };

  const expectHubCleanup = async ({
    responseId,
    surveyId,
    workspaceId,
    organizationId,
    directoryId,
    otherDirectoryId,
    otherResponseId,
  }: {
    responseId: string;
    surveyId: string;
    workspaceId: string;
    organizationId: string;
    directoryId: string;
    otherDirectoryId: string;
    otherResponseId: string;
  }) => {
    const rows = (await cleanupRows()).filter((row) => row.kind === "hubResponses");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      organizationId,
      workspaceId,
      surveyId,
      attempts: 0,
    });
    expect(rows[0].tenantIds).toEqual([directoryId]);
    expect(rows[0].tenantIds).not.toContain(otherDirectoryId);
    expect(rows[0].responseIds).toEqual([responseId]);
    expect(rows[0].responseIds).not.toContain(otherResponseId);
    expect(rows[0].nextAttemptAt.getTime()).toBeGreaterThan(settledAfter());
    expect(await prisma.response.findUnique({ where: { id: otherResponseId } })).not.toBeNull();
  };

  test("v1/dashboard single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    await deleteV1Response(responseId);

    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("v2 management single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    const result = await deleteV2Response(responseId);

    expect(result.ok).toBe(true);
    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("v3 single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    await deleteScopedResponse(responseId, { workspaceId: scope.workspaceId });

    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("a failure after queueing rolls the delete back and its queued cleanup with it", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);
    const { queuedBeforeRollback } = failAfterQueueingResponses();

    await expect(deleteV1Response(responseId)).rejects.toThrow("a later statement failed");

    expect(queuedBeforeRollback()).toBeGreaterThan(0);
    expect(await prisma.response.findUnique({ where: { id: responseId } })).not.toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });
});
