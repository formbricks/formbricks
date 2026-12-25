import type { TV3ResponseTable } from "@/app/api/v3/charts/lib/resources";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";

export type TResponseTablePage = { rows: TChartDataRow[]; table: TV3ResponseTable };
export type TResponseTableRow = { id: string; cells: TChartDataRow };

/**
 * The rows of the pages read so far. A response that arrives between two reads moves the later ones down a
 * place, so the next page can start with a row already shown; it is kept once.
 */
export const joinResponseTablePages = (pages: readonly TResponseTablePage[]): TResponseTableRow[] => {
  const rows = new Map<string, TResponseTableRow>();
  for (const page of pages) {
    page.rows.forEach((cells, index) => {
      const id = page.table.rowIds[index];
      if (!rows.has(id)) rows.set(id, { id, cells });
    });
  }
  return [...rows.values()];
};
