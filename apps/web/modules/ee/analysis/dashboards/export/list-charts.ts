import type { TV3DashboardResource } from "@/app/api/v3/dashboards/lib/resources";
import type { TExportChart } from "./types";

type TWidget = TV3DashboardResource["widgets"][number];
type TListedChart = Pick<TExportChart, "name" | "type" | "config" | "pages"> & { id: string };

/** The dashboard's charts in reading order, page by page, each once with the names of the pages it is on. */
export const listExportedCharts = ({
  pages,
  widgets,
}: Pick<TV3DashboardResource, "pages" | "widgets">): TListedChart[] => {
  const byChart = new Map<string, TListedChart>();
  const readingOrder = (a: TWidget, b: TWidget) => a.layout.y - b.layout.y || a.layout.x - b.layout.x;
  for (const page of pages.toSorted((a, b) => a.order - b.order)) {
    for (const { chart } of widgets.filter(({ pageId }) => pageId === page.id).toSorted(readingOrder)) {
      if (!chart) continue;
      const listed: TListedChart = byChart.get(chart.id) ?? {
        id: chart.id,
        name: chart.name,
        type: chart.type,
        config: chart.config,
        pages: [],
      };
      // One page is the dashboard itself, and has no name worth a line.
      if (pages.length > 1 && !listed.pages.includes(page.name)) listed.pages.push(page.name);
      byChart.set(chart.id, listed);
    }
  }
  return [...byChart.values()];
};
