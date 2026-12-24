import {
  DASHBOARD_ID,
  PAGE_1,
  PAGE_2,
  expectNothingWritten,
  keepAll,
  makeTx,
  placesWritten,
  replace,
  stored,
  stub,
} from "./__mocks__/replace-service-setup";
import { describe, expect, test } from "vitest";
import { planNewWidget } from "./widget-service";

describe("replaceDashboardRow: pages", () => {
  const pagesAsStored = [
    { pageId: PAGE_1, name: "Overview", order: 0 },
    { pageId: PAGE_2, name: "Details", order: 1 },
  ];

  test("refuses a page that is not one of the dashboard's", async () => {
    const tx = stub(makeTx());
    expect(
      await replace({
        pages: [...pagesAsStored, { pageId: "clpg_foreign", name: "X", order: 2 }],
        widgets: keepAll,
      })
    ).toEqual({ kind: "unknownPages", pageIds: ["clpg_foreign"] });
    expectNothingWritten(tx);
  });

  test("creates a new page and puts a new block on it by its key", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [...pagesAsStored, { key: "draft-1", name: "Notes", order: 2 }],
      widgets: [...keepAll, { kind: "separator", pageKey: "draft-1", layout: { x: 0, y: 0, w: 12, h: 1 } }],
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          dashboardId: DASHBOARD_ID,
          name: "Notes",
          order: 2,
          teamLimited: false,
          teamLimits: { create: [] },
        },
      })
    );
    expect(tx.dashboardWidget.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ pageId: "clpg_new_1", kind: "separator", chartId: null })],
    });
  });

  test("renames and reorders kept pages, and deletes a page left out after moving widgets off it", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [{ pageId: PAGE_1, name: "Summary", order: 0 }],
      widgets: [
        keepAll[0],
        keepAll[1],
        { ...keepAll[2], pageId: PAGE_1, layout: { x: 0, y: 4, w: 9, h: 2 } },
      ],
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPage.update).toHaveBeenCalledTimes(1);
    expect(tx.dashboardPage.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PAGE_1 }, data: { name: "Summary", order: 0 } })
    );
    expect(placesWritten(tx).pageIds).toEqual([PAGE_1, PAGE_1, PAGE_1]);
    expect(tx.dashboardPage.deleteMany).toHaveBeenCalledWith({
      where: { dashboardId: DASHBOARD_ID, id: { in: [PAGE_2] } },
    });
    // The page delete comes after the widgets moved off it, or it would take them along.
    expect(tx.dashboardPage.deleteMany.mock.invocationCallOrder[0]).toBeGreaterThan(
      tx.$executeRaw.mock.invocationCallOrder[0]
    );
  });

  test("writes no page whose name and order are unchanged", async () => {
    const tx = stub(makeTx());
    expect((await replace({ pages: pagesAsStored, widgets: keepAll })).kind).toBe("ok");
    expect(tx.dashboardPage.update).not.toHaveBeenCalled();
  });

  test("puts a new widget without a page on the page shown first, not the one sent first", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [pagesAsStored[1], pagesAsStored[0]],
      widgets: [...keepAll, { kind: "separator", layout: { x: 0, y: 8, w: 12, h: 1 } }],
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardWidget.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ pageId: PAGE_1, kind: "separator" })],
    });
  });

  test("refuses a widget left on a page the save removes", async () => {
    const tx = stub(makeTx());
    expect(await replace({ pages: [pagesAsStored[0]], widgets: keepAll })).toMatchObject({
      kind: "invalidWidget",
      index: 2,
      name: "pageId",
    });
    expectNothingWritten(tx);
  });

  test("a team limit sent back unchanged needs no permission", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [pagesAsStored[0], { ...pagesAsStored[1], teamIds: ["clteam_a"] }],
      widgets: keepAll,
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPageTeam.deleteMany).not.toHaveBeenCalled();
    expect(tx.team.findMany).not.toHaveBeenCalled();
  });

  test("refuses a team limit change from someone who may not manage access, and writes nothing", async () => {
    const tx = stub(makeTx());
    expect(
      await replace({ pages: [pagesAsStored[0], { ...pagesAsStored[1], teamIds: [] }], widgets: keepAll })
    ).toEqual({ kind: "accessDenied" });
    expectNothingWritten(tx);
  });

  test("refuses a team a page cannot be limited to", async () => {
    const tx = stub(makeTx({ teams: [] }));
    expect(
      await replace({
        pages: [{ ...pagesAsStored[0], teamIds: ["clteam_b"] }, pagesAsStored[1]],
        widgets: keepAll,
        canManageAccess: true,
      })
    ).toEqual({ kind: "ineligibleTeams", teamIds: ["clteam_b"] });
    expectNothingWritten(tx);
  });

  test("replaces a changed team limit for someone who may manage access", async () => {
    const tx = stub(makeTx({ teams: [{ id: "clteam_b" }] }));
    const result = await replace({
      pages: [
        { ...pagesAsStored[0], teamIds: ["clteam_b"] },
        { ...pagesAsStored[1], teamIds: null },
      ],
      widgets: keepAll,
      canManageAccess: true,
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPageTeam.createMany).toHaveBeenCalledWith({
      data: [{ pageId: PAGE_1, teamId: "clteam_b" }],
    });
    expect(tx.dashboardPageTeam.deleteMany).toHaveBeenCalledWith({ where: { pageId: PAGE_2 } });
    expect(tx.dashboardPage.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PAGE_1 }, data: { teamLimited: true } })
    );
    expect(tx.dashboardPage.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PAGE_2 }, data: { teamLimited: false } })
    );
  });

  // P-ENG-110: an empty access selector means no access, so an empty list keeps the page limited.
  test("limits a page to no team with an empty list, keeping it limited", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [pagesAsStored[0], { ...pagesAsStored[1], teamIds: [] }],
      widgets: keepAll,
      canManageAccess: true,
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPageTeam.deleteMany).toHaveBeenCalledWith({ where: { pageId: PAGE_2 } });
    expect(tx.dashboardPageTeam.createMany).not.toHaveBeenCalled();
    expect(tx.dashboardPage.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PAGE_2 }, data: { teamLimited: true } })
    );
  });

  test("an empty list sent for a page already limited to no team needs no permission", async () => {
    const tx = stub(
      makeTx({
        found: {
          ...stored,
          pages: [stored.pages[0], { ...stored.pages[1], teamLimits: [] }],
        },
      })
    );
    const result = await replace({
      pages: [pagesAsStored[0], { ...pagesAsStored[1], teamIds: [] }],
      widgets: keepAll,
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardPageTeam.deleteMany).not.toHaveBeenCalled();
  });

  // Like PAGE_READ_ORDER: two kept pages tied on `order` are shown by when they were added, not as sent.
  test("breaks a tie between kept pages by when they were added, for a new widget without a page", async () => {
    const tx = stub(makeTx());
    const result = await replace({
      pages: [
        { ...pagesAsStored[1], order: 0 },
        { ...pagesAsStored[0], order: 0 },
      ],
      widgets: [...keepAll, { kind: "separator", layout: { x: 0, y: 8, w: 12, h: 1 } }],
    });
    expect(result.kind).toBe("ok");
    expect(tx.dashboardWidget.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ pageId: PAGE_1, kind: "separator" })],
    });
  });
});

describe("planNewWidget", () => {
  const size = { x: 0, y: 0, w: 4, h: 4 };

  test("places a new widget in the first open slot while the grid has room", () => {
    expect(planNewWidget({ siblings: [], widgetCount: 0, size })).toEqual({
      kind: "ok",
      layout: { x: 0, y: 0, w: 4, h: 4 },
      order: 0,
    });
  });

  test("refuses a slot below the grid's last row, which a whole-dashboard save could not carry", () => {
    const siblings = Array.from({ length: 126 }, (_, index) => ({
      id: `widget-${index.toString()}`,
      layout: { x: 0, y: index * 32, w: 12, h: 32 },
      order: index,
    }));
    expect(planNewWidget({ siblings, widgetCount: 126, size })).toEqual({ kind: "noSpace" });
  });
});
