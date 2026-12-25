import type { TXlsxCell } from "@/lib/analysis-export/xlsx-writer";
import type { TExportSheet } from "./types";

/** A long text takes as much memory as several cells, so every this many characters count as one more. */
const CHARACTERS_PER_CELL = 200;

const cellCost = (cell: TXlsxCell): number =>
  typeof cell === "string" ? 1 + Math.floor(cell.length / CHARACTERS_PER_CELL) : 1;

/** The cells a file still has room for, shared by its charts as they are read. */
export const createCellBudget = (maxCells: number) => {
  let left = maxCells;
  return {
    isSpent: () => left <= 0,
    /** Makes room for a sheet's rows; false, taking nothing, when they don't fit. */
    take: ({ rows }: Pick<TExportSheet, "rows">): boolean => {
      const cells = rows.reduce(
        (sum, row) => row.reduce<number>((all, cell) => all + cellCost(cell), sum),
        0
      );
      if (cells > left) return false;
      left -= cells;
      return true;
    },
  };
};
