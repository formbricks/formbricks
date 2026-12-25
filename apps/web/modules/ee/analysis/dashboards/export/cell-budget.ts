import type { TExportSheet } from "./types";

/** The cells a file still has room for, shared by its charts as they are read. */
export const createCellBudget = (maxCells: number) => {
  let left = maxCells;
  return {
    isSpent: () => left <= 0,
    /** Makes room for a sheet's rows; false, taking nothing, when they don't fit. */
    take: ({ rows, header }: Pick<TExportSheet, "rows" | "header">): boolean => {
      const cells = rows.length * header.length;
      if (cells > left) return false;
      left -= cells;
      return true;
    },
  };
};
