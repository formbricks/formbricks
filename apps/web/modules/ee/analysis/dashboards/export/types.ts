import type { TFunction } from "i18next";
import type { TV3DashboardChartData } from "@/app/api/v3/dashboards/lib/resources";
import type { TXlsxCell } from "@/lib/analysis-export/xlsx-writer";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";

/** The most responses of one Response table a download holds. */
export const MAX_EXPORTED_RESPONSES = 5000;

/** One sheet of the file: lines saying what it is, then the table. */
export type TExportSheet = {
  /** What the sheet is named after; Excel's rules are applied to all names together. */
  name: string;
  intro: string[];
  header: string[];
  rows: TXlsxCell[][];
};

/** What the sheets are written with: the reader's language and the organization's reporting time zone. */
export type TExportContext = {
  t: TFunction;
  locale: string;
  timeZone: string;
  /** When it was downloaded, which relative dates are counted from. */
  now: Date;
  /** A filter field as the dashboard's filter bar names it. */
  fieldLabel: (field: string) => string;
};

/** A chart's data, whole: a Response table also says how many responses it has when it was cut. */
export type TExportChartData = Omit<TV3DashboardChartData, "table"> & {
  table?: NonNullable<TV3DashboardChartData["table"]> & { totalResponses?: number };
};

export type TExportChart = {
  name: string;
  type: TChartType;
  /** The dashboard pages it is on, in order; empty when the dashboard has a single one. */
  pages: string[];
  /** Its data, or why there is none. */
  result: { data: TExportChartData } | { error: string | undefined };
};
