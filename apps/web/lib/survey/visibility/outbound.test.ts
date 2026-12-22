import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  assertNewlyAttachedSurveysAttachable,
  assertNewlyAttachedSurveysWorkspaceVisible,
  findNewlyAttachedNotWorkspaceVisibleSurveyIds,
  findNotWorkspaceVisibleSurveyIds,
  findSurveyIdsOutsideWorkspace,
  isSurveyOutboundAllowed,
} from "./outbound";

const readiness = vi.hoisted(() => ({ ready: true }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: () => Promise.resolve(readiness.ready),
}));
vi.mock("@formbricks/database", () => ({ prisma: { survey: { findMany: vi.fn() } } }));

const settled = { visibilityProjectedVersion: 2, visibilityVersion: 2 };

beforeEach(() => {
  vi.mocked(prisma.survey.findMany).mockReset();
  readiness.ready = true;
});

describe("isSurveyOutboundAllowed", () => {
  test.each([
    ["a settled workspace-visible survey", { ...settled, visibility: "workspace" as const }, true],
    ["a restricted survey", { ...settled, visibility: "restricted" as const }, false],
    [
      "a pending grant (still restricted until the graph holds it)",
      { visibility: "workspace" as const, visibilityProjectedVersion: 2, visibilityVersion: 3 },
      false,
    ],
    [
      "a just-created workspace survey, in its initial projection",
      { visibility: "workspace" as const, visibilityProjectedVersion: -1, visibilityVersion: 0 },
      true,
    ],
    [
      "a grant made before the first acknowledgement (still pending)",
      { visibility: "workspace" as const, visibilityProjectedVersion: -1, visibilityVersion: 2 },
      false,
    ],
    [
      "a just-created restricted survey, in its initial projection",
      { visibility: "restricted" as const, visibilityProjectedVersion: -1, visibilityVersion: 0 },
      false,
    ],
  ])("%s", (_label, row, expected) => {
    expect(isSurveyOutboundAllowed(row)).toBe(expected);
  });

  test("always denies restricted outbound data", () => {
    expect(isSurveyOutboundAllowed({ ...settled, visibility: "restricted" })).toBe(false);
  });
});

describe("findNotWorkspaceVisibleSurveyIds", () => {
  test("queries restricted and pending surveys among the given ids, once each", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "s2" }]);

    await expect(findNotWorkspaceVisibleSurveyIds(["s1", "s2", "s1"])).resolves.toEqual(["s2"]);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["s1", "s2"] },
        OR: [
          { visibility: "restricted" },
          { visibilityPending: true, NOT: { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } } },
        ],
      },
      select: { id: true },
    });
  });

  test("checks visibility with readiness cleared and skips an empty input", async () => {
    readiness.ready = false;
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "s1" }]);
    await expect(findNotWorkspaceVisibleSurveyIds(["s1"])).resolves.toEqual(["s1"]);
    readiness.ready = true;
    await expect(findNotWorkspaceVisibleSurveyIds([])).resolves.toEqual([]);
    expect(prisma.survey.findMany).toHaveBeenCalledOnce();
  });
});

describe("newly attached surveys", () => {
  test("only checks surveys the connection did not already have", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);

    await findNewlyAttachedNotWorkspaceVisibleSurveyIds(["kept", "added"], ["kept"]);

    expect(vi.mocked(prisma.survey.findMany).mock.calls[0][0]?.where?.id).toEqual({ in: ["added"] });
  });

  test("reads the surveys through the client it is given, so a transaction needs no second connection", async () => {
    const tx = { survey: { findMany: vi.fn().mockResolvedValue([{ id: "added" }]) } };

    await expect(
      assertNewlyAttachedSurveysWorkspaceVisible(["kept", "added"], ["kept"], tx as never)
    ).rejects.toBeInstanceOf(OperationNotAllowedError);

    expect(tx.survey.findMany.mock.calls[0][0]?.where?.id).toEqual({ in: ["added"] });
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("refuses the server action with the outbound-block copy", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "added" }]);

    await expect(assertNewlyAttachedSurveysWorkspaceVisible(["added"])).rejects.toBeInstanceOf(
      OperationNotAllowedError
    );
  });
});

describe("surveys outside the connection's workspace (ENG-7147)", () => {
  test("names the ids that are not surveys of the workspace, foreign and missing alike", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "own" }]);

    await expect(findSurveyIdsOutsideWorkspace(["own", "foreign", "missing", "own"], "ws1")).resolves.toEqual(
      ["foreign", "missing"]
    );
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["own", "foreign", "missing"] }, workspaceId: "ws1" },
      select: { id: true },
    });
  });

  test("skips the query for no ids", async () => {
    await expect(findSurveyIdsOutsideWorkspace([], "ws1")).resolves.toEqual([]);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("refuses a newly attached survey of another workspace as not found, before its visibility is read", async () => {
    // The workspace lookup finds none of the ids; a restricted foreign survey must not reach the
    // visibility check, whose refusal would tell the caller the survey is restricted.
    mockedPrisma(prisma).survey.findMany.mockResolvedValueOnce([]);

    await expect(assertNewlyAttachedSurveysAttachable("ws1", ["foreign"])).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
    expect(prisma.survey.findMany).toHaveBeenCalledOnce();
  });

  test("then refuses a restricted survey of the workspace with the outbound-block copy", async () => {
    mockedPrisma(prisma)
      .survey.findMany.mockResolvedValueOnce([{ id: "own" }])
      .mockResolvedValueOnce([{ id: "own" }]);

    await expect(assertNewlyAttachedSurveysAttachable("ws1", ["own"])).rejects.toBeInstanceOf(
      OperationNotAllowedError
    );
  });

  test("checks only surveys the connection did not already have, so a saved legacy id does not block an edit", async () => {
    mockedPrisma(prisma)
      .survey.findMany.mockResolvedValueOnce([{ id: "added" }])
      .mockResolvedValueOnce([]);

    await expect(
      assertNewlyAttachedSurveysAttachable("ws1", ["legacy-foreign", "added"], ["legacy-foreign"])
    ).resolves.toBeUndefined();
    expect(vi.mocked(prisma.survey.findMany).mock.calls[0][0]?.where).toEqual({
      id: { in: ["added"] },
      workspaceId: "ws1",
    });
  });
});
