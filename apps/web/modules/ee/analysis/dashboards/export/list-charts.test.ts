import { expect, test } from "vitest";
import type { TV3DashboardResource } from "@/app/api/v3/dashboards/lib/resources";
import { listExportedCharts } from "./list-charts";

type TWidget = TV3DashboardResource["widgets"][number];

const page = (id: string, order: number) => ({ id, name: id, order, limited: false, teamIds: [] });
const widget = (pageId: string, chartId: string | null, x: number, y: number) =>
  ({
    pageId,
    chartId,
    layout: { x, y, w: 4, h: 4 },
    chart: chartId === null ? null : { id: chartId, name: chartId, type: "bar" },
  }) as TWidget;

test("lists charts page by page in reading order, each once with every page it is on", () => {
  const charts = listExportedCharts({
    pages: [page("Details", 1), page("Overview", 0)],
    widgets: [
      widget("Details", "nps", 0, 0),
      widget("Details", "topics", 0, 4),
      widget("Overview", "right", 6, 0),
      widget("Overview", "nps", 0, 4),
      widget("Overview", "left", 0, 0),
      widget("Overview", null, 0, 9),
    ],
  });
  expect(charts.map(({ id, pages }) => [id, pages])).toEqual([
    ["left", ["Overview"]],
    ["right", ["Overview"]],
    ["nps", ["Overview", "Details"]],
    ["topics", ["Details"]],
  ]);
});

test("names no page on a dashboard with a single one", () => {
  const [chart] = listExportedCharts({ pages: [page("Main", 0)], widgets: [widget("Main", "nps", 0, 0)] });
  expect(chart.pages).toEqual([]);
});
