import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  WRITE,
  apiKeyAuth,
  createDirectory,
  createTargetedSurvey,
  createWorkspace,
  directoryOf,
  layout,
  link,
  makeKey,
  owner,
  problemOf,
  restrict,
  seed,
  surveyOf,
  unlink,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/workspace-links";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";

/**
 * Unlinking a workspace through v3, and the targeted surveys an unlink cuts off (ENG-7746, ADR 0063, ADR 0096).
 *
 * Against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. The rules are
 * the contact directory service's; these prove the v3 layer asks for Contact directories write plus manage
 * on the workspace, and answers the rules with the published problems.
 *
 * Each test makes the directories and workspaces it changes, so no test depends on another's leftovers.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));
// The real viewer, watched: an unlink with a choice can't refuse, so it shouldn't resolve one.
vi.mock("./targeted-surveys-viewer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./targeted-surveys-viewer")>();
  return { ...actual, resolveV3TargetedSurveysViewer: vi.fn(actual.resolveV3TargetedSurveysViewer) };
});
// The audit entries the operations queue; the audit log's own storage is not part of this test.
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(() => Promise.resolve()),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
  vi.mocked(queueAuditEvent).mockClear();
});

describe("unlinking a workspace", () => {
  test("only clears its link: contacts and segments stay in the directory (ADR 0063)", async () => {
    const [kept, leaving] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([kept, leaving]);
    const contact = await prisma.contact.create({
      data: { workspaceId: leaving, directoryId: directory.id },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await unlink(
      apiKeyAuth(await makeKey("unlinker", WRITE, [{ workspaceId: leaving, permission: "manage" }])),
      directory.id,
      leaving,
      undefined,
      auditLog
    );

    expect(response.status).toBe(204);
    expect(await directoryOf(leaving)).toBeNull();
    expect(await directoryOf(kept)).toBe(directory.id);
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).toMatchObject({
      directoryId: directory.id,
    });
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { workspaceIds: [kept, leaving].sort() },
      newObject: { workspaceIds: [kept], pausedSurveyIds: [] },
    });
    // A directory left with workspaces stays active; so does one left with none (ADR 0064).
    expect(
      (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } })).isArchived
    ).toBe(false);
  });

  test.each([
    [undefined, 1],
    ["pause", 1],
    ["keep", 0],
  ] as const)("with targetedSurveys %s, resolves the refusal's viewer %i times", async (choice, calls) => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    vi.mocked(resolveV3TargetedSurveysViewer).mockClear();

    expect((await unlink(owner(), directory.id, workspaceId, choice)).status).toBe(204);
    expect(resolveV3TargetedSurveysViewer).toHaveBeenCalledTimes(calls);
  });

  test("unlinking a workspace the directory doesn't have changes nothing and answers 204", async () => {
    const [linkedElsewhere, unlinkedWorkspace] = [await createWorkspace(), await createWorkspace()];
    const elsewhere = await createDirectory([linkedElsewhere]);
    const directory = await createDirectory();

    expect((await unlink(owner(), directory.id, linkedElsewhere)).status).toBe(204);
    expect((await unlink(owner(), directory.id, unlinkedWorkspace)).status).toBe(204);
    expect(await directoryOf(linkedElsewhere)).toBe(elsewhere.id);
  });

  test("with targeted surveys and no choice, it is a 409 listing them, and nothing changes", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const running = await createTargetedSurvey(workspaceId, directory.id, "B running");
    const scheduled = await createTargetedSurvey(workspaceId, directory.id, "A scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    await createTargetedSurvey(workspaceId, directory.id, "C draft", { status: "draft" });

    const response = await unlink(owner(), directory.id, workspaceId);

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_workspace_has_targeted_surveys",
    });
    expect((await problemOf(response)).details).toEqual({
      workspaceId,
      targetedSurveys: [
        { id: scheduled.surveyId, name: "A scheduled", status: "paused" },
        { id: running.surveyId, name: "B running", status: "inProgress" },
      ],
      totalCount: 2,
      hiddenCount: 0,
    });
    expect(await directoryOf(workspaceId)).toBe(directory.id);
    expect((await surveyOf(running.surveyId)).status).toBe("inProgress");
  });

  test("an API key's 409 names only the surveys it could read: a restricted one is counted, never named", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const shared = await createTargetedSurvey(workspaceId, directory.id, "Shared");
    const restricted = await createTargetedSurvey(workspaceId, directory.id, "Restricted secret");
    await restrict(restricted.surveyId);
    const writer = apiKeyAuth(await makeKey("unlinker", WRITE, [{ workspaceId, permission: "manage" }]));

    const response = await unlink(writer, directory.id, workspaceId);

    expect(response.status).toBe(409);
    const body = await response.clone().text();
    expect(body).not.toContain("Restricted secret");
    expect(body).not.toContain(restricted.surveyId);
    expect((await problemOf(response)).details).toEqual({
      workspaceId,
      targetedSurveys: [{ id: shared.surveyId, name: "Shared", status: "inProgress" }],
      totalCount: 2,
      hiddenCount: 1,
    });
    // An Owner sees every survey of the organization, the restricted one included.
    expect((await problemOf(await unlink(owner(), directory.id, workspaceId))).details).toMatchObject({
      totalCount: 2,
      hiddenCount: 0,
    });
  });

  test("pause is a 403 that changes nothing while a survey it would pause is one the caller can't change", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const shared = await createTargetedSurvey(workspaceId, directory.id, "Shared");
    const restricted = await createTargetedSurvey(workspaceId, directory.id, "Restricted");
    await restrict(restricted.surveyId);
    const writer = apiKeyAuth(await makeKey("pauser", WRITE, [{ workspaceId, permission: "manage" }]));

    const response = await unlink(writer, directory.id, workspaceId, "pause");

    expect(response.status).toBe(403);
    expect(await directoryOf(workspaceId)).toBe(directory.id);
    for (const { surveyId } of [shared, restricted]) {
      expect((await surveyOf(surveyId)).status).toBe("inProgress");
    }
    // `keep` pauses nothing, so the same key may unlink with it.
    expect((await unlink(writer, directory.id, workspaceId, "keep")).status).toBe(204);
  });

  test("pause pauses the targeted surveys in the same write and audits each as a survey update", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const running = await createTargetedSurvey(workspaceId, directory.id, "Running");
    const scheduled = await createTargetedSurvey(workspaceId, directory.id, "Scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    const auditLog = { action: "updated", targetType: "contactDirectory", status: "success" } as TV3AuditLog;

    const response = await unlink(owner(), directory.id, workspaceId, "pause", auditLog);

    expect(response.status).toBe(204);
    expect(await directoryOf(workspaceId)).toBeNull();
    for (const { surveyId, segmentId } of [running, scheduled]) {
      expect(await surveyOf(surveyId)).toEqual({ status: "paused", publishOn: null, segmentId });
    }
    expect((auditLog.newObject as { pausedSurveyIds: string[] }).pausedSurveyIds.sort()).toEqual(
      [running.surveyId, scheduled.surveyId].sort()
    );
    const surveyAudits = vi
      .mocked(queueAuditEvent)
      .mock.calls.map(([event]) => event)
      .filter((event) => event.targetType === "survey");
    expect(surveyAudits.map((event) => event.targetId).sort()).toEqual(
      [running.surveyId, scheduled.surveyId].sort()
    );
    expect(surveyAudits[0]).toMatchObject({
      action: "updated",
      organizationId: layout.organizationId,
      newObject: { status: "paused", publishOn: null },
    });
  });

  test("keep changes nothing else: the surveys keep running on their segments, and relinking restores them", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const targeted = await createTargetedSurvey(workspaceId, directory.id, "Running");

    expect((await unlink(owner(), directory.id, workspaceId, "keep")).status).toBe(204);

    expect(await directoryOf(workspaceId)).toBeNull();
    expect(await surveyOf(targeted.surveyId)).toEqual({
      status: "inProgress",
      publishOn: null,
      segmentId: targeted.segmentId,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: targeted.segmentId } })).toMatchObject({
      directoryId: directory.id,
    });
    expect(vi.mocked(queueAuditEvent).mock.calls.some(([event]) => event.targetType === "survey")).toBe(
      false
    );

    expect((await link(owner(), directory.id, workspaceId)).status).toBe(200);
    expect(await directoryOf(workspaceId)).toBe(directory.id);
    expect((await surveyOf(targeted.surveyId)).segmentId).toBe(targeted.segmentId);
  });
});
