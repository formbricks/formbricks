import {
  DASHBOARD_ID,
  LOCKED_AT,
  PAGE_1,
  PAGE_2,
  WORKSPACE_ID,
  expectNothingWritten,
  keepAll,
  makeTx,
  placesWritten,
  replace,
  stub,
  textOnPage2,
  widgetA,
  widgetB,
} from "./__mocks__/replace-service-setup";
import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";

describe("replaceDashboardRow: the version and the widgets", () => {
  test("is gone when the dashboard cannot be locked", async () => {
    const tx = stub(makeTx({ locked: null }));
    expect(await replace({ widgets: [] })).toEqual({ kind: "gone" });
    expect(tx.dashboard.findUnique).not.toHaveBeenCalled();
  });

  test("refuses a stale version, naming the current one, and writes nothing", async () => {
    const tx = stub(makeTx());
    expect(await replace({ expectedUpdatedAt: new Date(LOCKED_AT.getTime() - 1), widgets: [] })).toEqual({
      kind: "stale",
      currentUpdatedAt: LOCKED_AT,
    });
    expectNothingWritten(tx);
  });

  test("refuses widgets that are not on the dashboard, naming them", async () => {
    const tx = stub(makeTx());
    expect(
      await replace({
        widgets: [...keepAll, { widgetId: "clwg_foreign", layout: { x: 0, y: 8, w: 4, h: 4 } }],
      })
    ).toEqual({ kind: "unknownWidgets", widgetIds: ["clwg_foreign"] });
    expectNothingWritten(tx);
  });

  test("with requireEveryWidget, refuses a list that leaves a widget out, and removes nothing", async () => {
    const tx = stub(makeTx());
    expect(await replace({ widgets: keepAll.slice(0, 2), requireEveryWidget: true })).toEqual({
      kind: "missingWidgets",
      widgetIds: [textOnPage2.id],
    });
    expectNothingWritten(tx);
  });

  test("refuses widgets overlapping on one page, naming both", async () => {
    const tx = stub(makeTx());
    expect(
      await replace({
        widgets: [
          { widgetId: widgetA.id, layout: { x: 0, y: 0, w: 6, h: 4 } },
          { widgetId: widgetB.id, layout: { x: 5, y: 0, w: 4, h: 4 } },
          keepAll[2],
        ],
      })
    ).toEqual({ kind: "overlap", widgetIds: [widgetB.id, widgetA.id] });
    expectNothingWritten(tx);
  });

  test("lets widgets on different pages share grid cells", async () => {
    stub(makeTx());
    expect(
      (
        await replace({
          widgets: [
            { widgetId: widgetA.id, layout: { x: 0, y: 0, w: 9, h: 2 } },
            { widgetId: widgetB.id, layout: { x: 9, y: 0, w: 3, h: 2 } },
            { widgetId: textOnPage2.id, layout: { x: 0, y: 0, w: 9, h: 2 } },
          ],
        })
      ).kind
    ).toBe("ok");
  });

  test("refuses a chart sent twice on one page, but takes it on two pages", async () => {
    let tx = stub(makeTx({ charts: [{ id: widgetA.chartId }] }));
    expect(
      await replace({
        widgets: [
          ...keepAll,
          { kind: "chart", chartId: widgetA.chartId, pageId: PAGE_1, layout: { x: 0, y: 4, w: 4, h: 4 } },
        ],
      })
    ).toEqual({ kind: "duplicateChart", chartId: widgetA.chartId });
    expectNothingWritten(tx);

    tx = stub(makeTx({ charts: [{ id: widgetA.chartId }] }));
    expect(
      (
        await replace({
          widgets: [
            ...keepAll,
            { kind: "chart", chartId: widgetA.chartId, pageId: PAGE_2, layout: { x: 0, y: 4, w: 4, h: 4 } },
          ],
        })
      ).kind
    ).toBe("ok");
    expect(tx.dashboardWidget.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          pageId: PAGE_2,
          kind: "chart",
          chartId: widgetA.chartId,
          content: Prisma.DbNull,
        }),
      ],
    });
  });

  test("refuses a new chart widget whose chart is not in the dashboard's workspace", async () => {
    const tx = stub(makeTx({ charts: [] }));
    expect(
      await replace({
        widgets: [
          ...keepAll,
          { kind: "chart", chartId: "clch_elsewhere", layout: { x: 0, y: 4, w: 4, h: 4 } },
        ],
      })
    ).toEqual({ kind: "invalidWidget", index: 3, name: "chartId", reason: "Not a chart of this workspace." });
    expect(tx.chart.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["clch_elsewhere"] }, workspaceId: WORKSPACE_ID } })
    );
    expectNothingWritten(tx);
  });

  test("refuses an empty text block, a foreign image file, and a kind that is not the stored one", async () => {
    stub(makeTx());
    expect(
      await replace({
        widgets: [
          ...keepAll,
          { kind: "text", content: { headline: " ", description: "" }, layout: { x: 0, y: 4, w: 9, h: 2 } },
        ],
      })
    ).toMatchObject({ kind: "invalidWidget", index: 3, name: "content" });

    stub(makeTx());
    expect(
      await replace({
        widgets: [
          ...keepAll,
          {
            kind: "image",
            content: {
              fileUrl: "/storage/clws_other/private/dashboards/cldb1/x.png",
              fit: "fit",
              position: "left",
              alt: "",
            },
            layout: { x: 0, y: 4, w: 3, h: 3 },
          },
        ],
      })
    ).toMatchObject({ kind: "invalidWidget", index: 3, name: "content" });

    stub(makeTx());
    expect(
      await replace({ widgets: [{ ...keepAll[0], kind: "image" }, keepAll[1], keepAll[2]] })
    ).toMatchObject({ kind: "invalidWidget", index: 0, name: "kind" });
  });

  test("saves name and places, removes an omitted widget, and moves updatedAt past the locked value", async () => {
    const tx = stub(makeTx());
    const moved = { x: 0, y: 4, w: 6, h: 4 };
    const result = await replace({
      name: "Renamed",
      widgets: [{ widgetId: widgetA.id, layout: moved, order: 5 }, keepAll[2]],
    });

    expect(result).toMatchObject({ kind: "ok", previous: { name: "Board" } });
    expect(tx.dashboardWidget.deleteMany).toHaveBeenCalledWith({
      where: { dashboardId: DASHBOARD_ID, id: { in: [widgetB.id] } },
    });
    expect(placesWritten(tx)).toEqual({
      ids: [widgetA.id, textOnPage2.id],
      pageIds: [PAGE_1, PAGE_2],
      layouts: [moved, textOnPage2.layout],
      orders: [5, null],
      contents: ["kept", "kept"],
      dashboardId: DASHBOARD_ID,
    });
    expect(tx.dashboard.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: "Renamed", updatedAt: new Date(LOCKED_AT.getTime() + 1) } })
    );
  });

  test("replaces a block's content when sent, and keeps it when not, in the one widget UPDATE", async () => {
    const tx = stub(makeTx());
    await replace({
      widgets: [
        keepAll[0],
        keepAll[1],
        { ...keepAll[2], content: { headline: "Hello", description: "World" } },
      ],
    });
    expect(placesWritten(tx).contents).toEqual(["kept", "kept", { headline: "Hello", description: "World" }]);
    expect(tx.dashboardWidget.update).not.toHaveBeenCalled();
  });
});
