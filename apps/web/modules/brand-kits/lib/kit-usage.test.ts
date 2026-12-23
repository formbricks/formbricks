import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import {
  BrandKitAvailabilityInUseError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
  DefaultBrandKitOwnerChangedError,
} from "./kit-errors";
import {
  countBrandKitSurveysInWorkspaces,
  getBrandKitPreviewWorkspaceId,
  getBrandKitWorkspaces,
  readUsage,
  setOrganizationDefaultBrandKit,
  writeAvailability,
} from "./kit-usage";
import { countBrandKitWorkflowsByWorkspace, moveWorkflowSteps, readWorkflowUsage } from "./workflow-usage";

vi.mock("server-only", () => ({}));

// The JSONB workflow queries run against real PostgreSQL in workflow-usage.integration.test.ts.
vi.mock("./workflow-usage", () => ({
  readWorkflowUsage: vi.fn(() => Promise.resolve({ workflows: [], workflowCount: 0 })),
  countBrandKitWorkflowsByWorkspace: vi.fn(() => Promise.resolve(new Map())),
  moveWorkflowSteps: vi.fn(() => Promise.resolve({ workflowIds: [], workspaceIds: [] })),
}));

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  brandKit: { findFirst: vi.fn() },
  organization: { update: vi.fn() },
}));

/** The transaction client `readUsage` and `writeAvailability` take. */
const usageTx = {
  brandKitWorkspace: { createMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  survey: { count: vi.fn(), findMany: vi.fn() },
  creative: { count: vi.fn(), findMany: vi.fn() },
  workspace: { count: vi.fn(), findMany: vi.fn() },
};
const asTx = usageTx as unknown as Prisma.TransactionClient;

const ORG_ID = "clorg11111111111111111111";
const KIT_ID = "clkit11111111111111111111";
const PREVIOUS_ID = "clkit22222222222222222222";
const READ_AT = new Date("2026-12-01T10:00:00.000Z");

// The row lock and the trigger interplay run against real PostgreSQL in kit-settings.integration.test.ts.
describe("setOrganizationDefaultBrandKit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(((callback: (client: typeof tx) => unknown) =>
      callback(tx)) as never);
    tx.$queryRaw.mockResolvedValue([{ defaultBrandKitId: PREVIOUS_ID, updatedAt: READ_AT }]);
    tx.brandKit.findFirst.mockResolvedValue({ id: KIT_ID });
  });

  test("without a precondition sets the kit and says which it replaced", async () => {
    expect(await setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).toEqual({ previousBrandKitId: PREVIOUS_ID });
    expect(tx.organization.update).toHaveBeenCalledWith({
      where: { id: ORG_ID },
      data: { defaultBrandKitId: KIT_ID },
      select: { id: true },
    });
  });

  test("with the updatedAt the caller read, writes", async () => {
    await setOrganizationDefaultBrandKit(ORG_ID, KIT_ID, new Date(READ_AT));

    expect(tx.organization.update).toHaveBeenCalled();
  });

  test("an organization changed since the caller's read throws, writing nothing", async () => {
    const expected = new Date("2026-12-01T09:00:00.000Z");
    const write = setOrganizationDefaultBrandKit(ORG_ID, KIT_ID, expected);

    await expect(write).rejects.toBeInstanceOf(DefaultBrandKitOwnerChangedError);
    await expect(write).rejects.toMatchObject({
      owner: "organization",
      expectedUpdatedAt: expected,
      currentUpdatedAt: READ_AT,
    });
    expect(tx.brandKit.findFirst).not.toHaveBeenCalled();
    expect(tx.organization.update).not.toHaveBeenCalled();
  });

  test("an unknown organization or kit throws not found", async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).rejects.toBeInstanceOf(
      BrandKitNotFoundError
    );

    tx.brandKit.findFirst.mockResolvedValueOnce(null);
    await expect(setOrganizationDefaultBrandKit(ORG_ID, KIT_ID)).rejects.toBeInstanceOf(
      BrandKitNotFoundError
    );
    expect(tx.organization.update).not.toHaveBeenCalled();
  });
});

const WS_A = "clwsa1111111111111111111";
const WS_B = "clwsb1111111111111111111";

describe("countBrandKitSurveysInWorkspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("counts each kit's surveys in the workspaces", async () => {
    vi.mocked(prisma.survey.groupBy).mockResolvedValue([
      { brandKitId: KIT_ID, _count: { _all: 3 } },
    ] as never);

    expect(await countBrandKitSurveysInWorkspaces([KIT_ID, PREVIOUS_ID], [WS_A])).toEqual(
      new Map([[KIT_ID, 3]])
    );
  });

  test("no kit or no workspace counts nothing, without asking", async () => {
    expect(await countBrandKitSurveysInWorkspaces([], [WS_A])).toEqual(new Map());
    expect(await countBrandKitSurveysInWorkspaces([KIT_ID], [])).toEqual(new Map());
    expect(prisma.survey.groupBy).not.toHaveBeenCalled();
  });
});

describe("readUsage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    usageTx.survey.findMany.mockResolvedValue([
      { id: "s1", name: "Survey", workspace: { id: WS_A, name: "Workspace A" } },
    ]);
    usageTx.survey.count.mockResolvedValue(25);
    usageTx.creative.findMany.mockResolvedValue([
      { id: "p1", name: "Beta pop-up", workspace: { id: WS_A, name: "Workspace A" } },
    ]);
    usageTx.creative.count.mockResolvedValue(2);
    usageTx.workspace.findMany.mockResolvedValue([{ id: WS_B, name: "Workspace B" }]);
  });

  test("lists the kit's first surveys and workflows with their workspace, how many there are, and its Workspace defaults", async () => {
    const workflow = { id: "w1", name: "Thanks", workspaceId: WS_B, workspaceName: "Workspace B" };
    vi.mocked(readWorkflowUsage).mockResolvedValueOnce({ workflows: [workflow], workflowCount: 3 });

    expect(
      await readUsage(asTx, { organizationId: ORG_ID, brandKitId: KIT_ID, isOrganizationDefault: true })
    ).toEqual({
      surveys: [{ id: "s1", name: "Survey", workspaceId: WS_A, workspaceName: "Workspace A" }],
      surveyCount: 25,
      workflows: [workflow],
      workflowCount: 3,
      popups: [{ id: "p1", name: "Beta pop-up", workspaceId: WS_A, workspaceName: "Workspace A" }],
      popupCount: 2,
      workspaces: [{ id: WS_B, name: "Workspace B" }],
      isOrganizationDefault: true,
    });
  });

  test("only in the given workspaces", async () => {
    await readUsage(asTx, {
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      isOrganizationDefault: false,
      workspaceIds: [WS_A],
    });

    expect(usageTx.survey.count).toHaveBeenCalledWith({
      where: { brandKitId: KIT_ID, workspaceId: { in: [WS_A] } },
    });
    expect(usageTx.creative.count).toHaveBeenCalledWith({
      where: { brandKitId: KIT_ID, type: "popup", workspaceId: { in: [WS_A] } },
    });
    expect(readWorkflowUsage).toHaveBeenCalledWith(asTx, {
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      workspaceIds: [WS_A],
    });
    expect(usageTx.workspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { defaultBrandKitId: KIT_ID, id: { in: [WS_A] } } })
    );
  });
});

describe("writeAvailability", () => {
  const write = (current: "all" | "workspaces", workspaceIds?: string[]) =>
    writeAvailability(asTx, {
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      current,
      next: workspaceIds ? { type: "workspaces", workspaceIds } : { type: "all" },
    });

  beforeEach(() => {
    vi.resetAllMocks();
    usageTx.workspace.count.mockResolvedValue(1);
    usageTx.brandKitWorkspace.findMany.mockResolvedValue([]);
    usageTx.workspace.findMany.mockResolvedValue([]);
    usageTx.survey.findMany.mockResolvedValue([]);
    usageTx.survey.count.mockResolvedValue(0);
    usageTx.creative.findMany.mockResolvedValue([]);
    usageTx.creative.count.mockResolvedValue(0);
  });

  test("available in all workspaces drops the selected ones", async () => {
    await write("workspaces");

    expect(usageTx.brandKitWorkspace.deleteMany).toHaveBeenCalledWith({ where: { brandKitId: KIT_ID } });
    expect(usageTx.brandKitWorkspace.createMany).not.toHaveBeenCalled();
  });

  test("a workspace of another organization is refused, writing nothing", async () => {
    usageTx.workspace.count.mockResolvedValue(1);

    await expect(write("workspaces", [WS_A, WS_B, WS_A])).rejects.toBeInstanceOf(
      BrandKitWorkspaceNotFoundError
    );
    expect(usageTx.brandKitWorkspace.createMany).not.toHaveBeenCalled();
  });

  test("selects the workspaces, dropping those it leaves when nothing there uses the kit", async () => {
    usageTx.brandKitWorkspace.findMany.mockResolvedValue([{ workspaceId: WS_B }]);

    await write("workspaces", [WS_A]);

    expect(usageTx.brandKitWorkspace.deleteMany).toHaveBeenCalledWith({
      where: { brandKitId: KIT_ID, workspaceId: { notIn: [WS_A] } },
    });
    expect(usageTx.brandKitWorkspace.createMany).toHaveBeenCalledWith({
      data: [{ brandKitId: KIT_ID, workspaceId: WS_A }],
      skipDuplicates: true,
    });
    // What doesn't count as use there (archived workflows, older versions) moves to the default kit.
    expect(moveWorkflowSteps).toHaveBeenCalledWith(asTx, {
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      toBrandKitId: null,
      workspaceIds: [WS_B],
    });
  });

  test("narrowing is refused while a workflow in a workspace it leaves uses the kit, and nothing moves", async () => {
    usageTx.brandKitWorkspace.findMany.mockResolvedValue([{ workspaceId: WS_B }]);
    vi.mocked(readWorkflowUsage).mockResolvedValueOnce({
      workflows: [{ id: "w1", name: "Thanks", workspaceId: WS_B, workspaceName: "B" }],
      workflowCount: 1,
    });

    await expect(write("workspaces", [WS_A])).rejects.toMatchObject({
      usage: { workflowCount: 1, surveyCount: 0 },
    });
    expect(moveWorkflowSteps).not.toHaveBeenCalled();
    expect(usageTx.brandKitWorkspace.deleteMany).not.toHaveBeenCalled();
  });

  test("narrowing from all workspaces is refused while a workspace it leaves still uses the kit", async () => {
    // The organization's other workspace (it leaves), then that workspace as a Workspace default.
    usageTx.workspace.findMany
      .mockResolvedValueOnce([{ id: WS_B }])
      .mockResolvedValueOnce([{ id: WS_B, name: "Workspace B" }]);

    const narrowing = write("all", [WS_A]);

    await expect(narrowing).rejects.toBeInstanceOf(BrandKitAvailabilityInUseError);
    await expect(narrowing).rejects.toMatchObject({
      usage: {
        surveyCount: 0,
        workspaces: [{ id: WS_B, name: "Workspace B" }],
        isOrganizationDefault: false,
      },
    });
    expect(usageTx.brandKitWorkspace.createMany).not.toHaveBeenCalled();
  });

  test("narrowing is refused while a survey in a workspace it leaves uses the kit", async () => {
    usageTx.brandKitWorkspace.findMany.mockResolvedValue([{ workspaceId: WS_B }]);
    usageTx.survey.count.mockResolvedValue(1);

    await expect(write("workspaces", [WS_A])).rejects.toBeInstanceOf(BrandKitAvailabilityInUseError);
  });

  test("narrowing is refused while a Pop-up in a workspace it leaves uses the kit", async () => {
    usageTx.brandKitWorkspace.findMany.mockResolvedValue([{ workspaceId: WS_B }]);
    usageTx.creative.count.mockResolvedValue(1);

    await expect(write("workspaces", [WS_A])).rejects.toMatchObject({ usage: { popupCount: 1 } });
    expect(usageTx.brandKitWorkspace.deleteMany).not.toHaveBeenCalled();
  });
});

describe("getBrandKitWorkspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([
      { id: WS_A, name: "A", defaultBrandKit: { id: KIT_ID, name: "Kit" } },
      { id: WS_B, name: "B", defaultBrandKit: null },
    ] as never);
    vi.mocked(prisma.survey.groupBy).mockResolvedValue([{ workspaceId: WS_A, _count: { _all: 2 } }] as never);
    vi.mocked(prisma.creative.groupBy).mockResolvedValue([
      { workspaceId: WS_B, _count: { _all: 1 } },
    ] as never);
  });

  test("a kit the organization doesn't have is not found", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue(null);

    await expect(getBrandKitWorkspaces(ORG_ID, KIT_ID)).rejects.toBeInstanceOf(BrandKitNotFoundError);
  });

  test("lists every workspace, whether the kit is available there, its default kit and surveys and workflows using the kit", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue({
      availability: "workspaces",
      workspaces: [{ workspaceId: WS_B }],
    } as never);
    vi.mocked(countBrandKitWorkflowsByWorkspace).mockResolvedValueOnce(new Map([[WS_B, 4]]));

    expect(await getBrandKitWorkspaces(ORG_ID, KIT_ID)).toEqual([
      {
        id: WS_A,
        name: "A",
        isAvailable: false,
        defaultBrandKit: { id: KIT_ID, name: "Kit" },
        surveyCount: 2,
        workflowCount: 0,
        popupCount: 0,
      },
      {
        id: WS_B,
        name: "B",
        isAvailable: true,
        defaultBrandKit: null,
        surveyCount: 0,
        workflowCount: 4,
        popupCount: 1,
      },
    ]);
  });

  test("a kit available in all workspaces is available in each", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue({ availability: "all", workspaces: [] } as never);

    const rows = await getBrandKitWorkspaces(ORG_ID, KIT_ID);

    expect(rows.map(({ isAvailable }) => isAvailable)).toEqual([true, true]);
  });
});

describe("getBrandKitPreviewWorkspaceId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("a workspace whose default the kit is", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValueOnce({ id: WS_B } as never);

    expect(await getBrandKitPreviewWorkspaceId(ORG_ID, KIT_ID)).toBe(WS_B);
  });

  test("else the organization's oldest workspace", async () => {
    vi.mocked(prisma.workspace.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: WS_A } as never);

    expect(await getBrandKitPreviewWorkspaceId(ORG_ID, KIT_ID)).toBe(WS_A);
  });

  test("null for an organization without workspaces", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);

    expect(await getBrandKitPreviewWorkspaceId(ORG_ID, KIT_ID)).toBeNull();
  });
});
