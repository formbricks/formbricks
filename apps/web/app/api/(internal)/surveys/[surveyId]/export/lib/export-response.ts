import "server-only";
import { Readable } from "node:stream";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TResponseFilterCriteria } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { buildAnalysisWhere, buildLowQualityScopeWhere, openAnalysisExport } from "@/lib/analysis-export";
import { rowCells } from "@/lib/analysis-export/analysis-workbook";
import {
  analysisColumnGroups,
  columnsByEntry,
  withoutColumnGroups,
} from "@/lib/analysis-export/column-groups";
import type { TExportColumnGroup } from "@/lib/analysis-export/column-selection";
import { getContactAttributeKeys } from "@/lib/analysis-export/contact-attribute-keys";
import { CSV_BOM, analysisCsvLine } from "@/lib/analysis-export/csv-file";
import { dataHeaderCells, dataParts } from "@/lib/analysis-export/data-files";
import {
  type TExcelSizeVerdict,
  type TExcelSizing,
  analysisWorkbookCells,
  excelSizeVerdict,
} from "@/lib/analysis-export/excel-size";
import { type TExportPlan, exportFileType } from "@/lib/analysis-export/export-request";
import {
  XLSX_LIMITS,
  XlsxLimitError,
  buildAnalysisWorkbook,
  createAnalysisZip,
  createSingleFileZip,
} from "@/lib/analysis-export/files";
import { createAnalysisRowBuilder } from "@/lib/analysis-export/row-builder";
import type { TAnalysisExport, TAnalysisResponseFields, TAnswerDisplay } from "@/lib/analysis-export/types";
import { standardColumnGroups } from "@/lib/response/standard-columns";
import { StandardExportTooLargeError, openStandardExport } from "@/lib/response/standard-export";
import { standardCsvStream, standardXlsxStream } from "@/lib/response/standard-export-files";
import { extractSurveyDetails, getResponsesFileName } from "@/lib/response/utils";
import { buildWhereClause } from "@/lib/response/where-clause";
import { ExportCancelledError, throwIfCancelled } from "@/lib/utils/export-cancelled";
import { loggableError } from "@/lib/utils/loggable-error";
import { EXCEL_EXPORT_MAX_CELLS } from "./export-limits";

/** The columns an Analysis export offers: all of them, the Include columns list switches some off. */
const ANALYSIS_EXPORT_FIELDS: TAnalysisResponseFields = {
  timestamp: true,
  finished: true,
  tags: true,
  contact: true,
  quotas: true,
  verifiedEmail: true,
  embeddedData: true,
  metadata: true,
  contactAttributes: true,
};

/** The batches of an export with a check before each, so a cancelled request stops reading the database. */
async function* abortableBatches<T>(batches: AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  throwIfCancelled(signal);
  for await (const batch of batches) {
    throwIfCancelled(signal);
    yield batch;
  }
}

/**
 * `batches` with its first batch already read, so a failure of the first query surfaces before the response
 * headers go out. A failure later can only cut the download short, so it is logged here (message-free: no
 * row data). Closing the iterator closes `batches`, whether or not anything was read from it.
 */
const primed = async <T>(batches: AsyncGenerator<T>, surveyId: string): Promise<AsyncIterable<T>> => {
  let first: IteratorResult<T> | undefined;
  try {
    first = await batches.next();
  } catch (error) {
    await batches.return(undefined);
    throw error;
  }

  const iterator: AsyncIterator<T> = {
    next: async () => {
      if (first) {
        const result = first;
        first = undefined;
        return result;
      }
      try {
        return await batches.next();
      } catch (error) {
        if (!(error instanceof ExportCancelledError)) {
          logger.error(
            { surveyId, err: loggableError(error) },
            "The Standard export failed after it started"
          );
        }
        throw error;
      }
    },
    return: async () => {
      first = undefined;
      await batches.return(undefined);
      return { done: true, value: undefined };
    },
  };
  return { [Symbol.asyncIterator]: () => iterator };
};

/** The same Analysis export, with that check between batches. */
export const stopWhenAborted = (exported: TAnalysisExport, signal: AbortSignal): TAnalysisExport => ({
  ...exported,
  rows: () => abortableBatches(exported.rows(), signal),
});

export const buildExportFileName = (surveyName: string, plan: TExportPlan): string =>
  getResponsesFileName(surveyName, exportFileType(plan).extension);

export type TExportCounts = {
  included: number;
  lowQualityLeftOut: number;
  /** The Low quality responses the filter reaches, in or out of the file: the dialog's "Include Low quality responses (N)". */
  lowQualityInScope: number;
  /** Every response of the survey, filter or not: the count line's "N responses total". */
  total: number;
  /** The Include columns list for this export. Standard and Analysis name their columns differently. */
  columnGroups: TExportColumnGroup[];
  /**
   * How big the Excel file of this selection would be against the cap, so the modal can switch Excel off
   * before anyone waits for a refusal. `null` for the Standard export, which the cap does not cover.
   */
  excel: TExcelSizeVerdict | null;
  /** What the modal sizes the workbook from when columns are switched off; `null` with `excel`. */
  excelSizing: TExcelSizing | null;
};

/** The Standard export's Include columns list: from the survey alone, so no response is read for it. */
const standardGroupsOf = (survey: TSurvey, isQuotasAllowed: boolean) =>
  standardColumnGroups({ survey, details: extractSurveyDetails(survey, []), isQuotasAllowed }).map(
    ({ id, label }) => ({ id, label })
  );

/** The Standard export's filter: every response, or (the dialog's checkbox off) only those without an outcome. */
const standardFilter = (
  filter: TResponseFilterCriteria | undefined,
  includeLowQuality: boolean
): TResponseFilterCriteria | undefined =>
  includeLowQuality ? filter : { ...filter, excludeLowQuality: true };

/**
 * The modal's count line: what the export writes, and the Low quality responses it leaves out. For an
 * Analysis export also the Excel size: the columns come from the survey alone, so no response is read.
 */
export const countExportResponses = async ({
  survey,
  plan,
  filter,
  includeLowQuality = plan.kind === "standard",
  isQuotasAllowed = false,
  timeZone,
}: {
  survey: TSurvey;
  plan: TExportPlan;
  filter?: TResponseFilterCriteria;
  /** Whether the file holds the Low quality responses. Default: the Standard export does, an Analysis export does not. */
  includeLowQuality?: boolean;
  isQuotasAllowed?: boolean;
  timeZone?: string;
}): Promise<TExportCounts> => {
  const lowQualityScope = buildLowQualityScopeWhere(survey, filter);
  const countLowQualityInScope = () =>
    lowQualityScope ? prisma.response.count({ where: lowQualityScope }) : Promise.resolve(0);
  if (plan.kind === "standard") {
    // Today's file keeps Low quality responses; the dialog's checkbox can leave them out.
    const [included, lowQualityInScope, total] = await Promise.all([
      prisma.response.count({
        where: {
          surveyId: survey.id,
          ...buildWhereClause(survey, standardFilter(filter, includeLowQuality)),
        },
      }),
      countLowQualityInScope(),
      prisma.response.count({ where: { surveyId: survey.id } }),
    ]);
    return {
      included,
      lowQualityLeftOut: includeLowQuality ? 0 : lowQualityInScope,
      lowQualityInScope,
      total,
      columnGroups: standardGroupsOf(survey, isQuotasAllowed),
      excel: null,
      excelSizing: null,
    };
  }
  const where = buildAnalysisWhere(survey, filter, includeLowQuality);
  const [included, lowQualityLeftOut, lowQualityInScope, total, contactAttributeKeys] = await Promise.all([
    prisma.response.count({ where: where.included }),
    where.lowQualityLeftOut ? prisma.response.count({ where: where.lowQualityLeftOut }) : 0,
    countLowQualityInScope(),
    prisma.response.count({ where: { surveyId: survey.id } }),
    getContactAttributeKeys(survey.workspaceId),
  ]);
  const { columns } = createAnalysisRowBuilder({
    survey,
    answers: plan.display,
    multiSelect: plan.multiSelect,
    fields: ANALYSIS_EXPORT_FIELDS,
    isQuotasAllowed,
    timeZone,
    contactAttributeKeys,
  });
  const cells = analysisWorkbookCells({
    display: plan.display,
    columns: columns.length,
    responses: included,
  });
  return {
    included,
    lowQualityLeftOut,
    lowQualityInScope,
    total,
    columnGroups: analysisColumnGroups(columns),
    excel: excelSizeVerdict(cells, EXCEL_EXPORT_MAX_CELLS),
    excelSizing: {
      parts: dataParts(plan.display).length,
      responses: included,
      columnsByEntry: columnsByEntry(columns),
    },
  };
};

const downloadHeaders = (plan: TExportPlan, fileName: string): Record<string, string> => ({
  "Content-Type": exportFileType(plan).mime,
  "Content-Disposition": `attachment; filename="${fileName}"`,
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
});

/** `data.csv` of an Analysis export, streamed batch by batch: one batch of rows in memory at a time. */
const streamAnalysisCsv = (
  exported: TAnalysisExport,
  display: "codes" | "text",
  questions: TAnswerDisplay | undefined
): ReadableStream<Uint8Array> => {
  const [part] = dataParts(display);
  const encoder = new TextEncoder();
  const batches = exported.rows();
  let started = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(
            encoder.encode(
              CSV_BOM + analysisCsvLine(dataHeaderCells(exported.columns, display, part.kind, questions))
            )
          );
          return;
        }
        const next = await batches.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(next.value.map((row) => analysisCsvLine(rowCells(row, part.kind))).join(""))
        );
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await batches.return();
    },
  });
};

export type TExportResult =
  | { ok: true; response: Response }
  | { ok: false; reason: "excel_too_large" | "no_columns"; message: string };

const NO_COLUMNS: TExportResult = {
  ok: false,
  reason: "no_columns",
  message: "Select at least 1 column to export.",
};

/**
 * The Standard export, streamed: its bytes are unchanged (ENG-6779 pins them), but they leave as the rows
 * are read, so memory holds one batch whatever the survey's size. `zip` only wraps them in a one-file archive.
 * What can be refused (no column left, a sheet Excel cannot hold) is refused here, before the response starts.
 */
const buildStandardResponse = async ({
  survey,
  plan,
  filter,
  includeLowQuality,
  excludedColumns,
  isQuotasAllowed,
  signal,
}: {
  survey: TSurvey;
  plan: Extract<TExportPlan, { kind: "standard" }>;
  filter?: TResponseFilterCriteria;
  includeLowQuality: boolean;
  excludedColumns: readonly string[];
  isQuotasAllowed: boolean;
  signal: AbortSignal;
}): Promise<TExportResult> => {
  const groups = standardGroupsOf(survey, isQuotasAllowed);
  if (groups.length > 0 && groups.every((group) => excludedColumns.includes(group.id))) return NO_COLUMNS;

  let exported;
  try {
    exported = await openStandardExport({
      surveyId: survey.id,
      filterCriteria: standardFilter(filter, includeLowQuality),
      excludedColumns,
      // +1 for the header row. Refused before anything is read but the count.
      maxResponses: plan.format === "xlsx" ? XLSX_LIMITS.rows - 1 : undefined,
      signal,
    });
  } catch (error) {
    if (!(error instanceof StandardExportTooLargeError)) throw error;
    return {
      ok: false,
      reason: "excel_too_large",
      message: `A sheet holds at most ${XLSX_LIMITS.rows} rows, this export needs ${error.responseCount + 1}. Export as CSV instead: CSV files have no size limit.`,
    };
  }
  if (plan.format === "xlsx" && exported.headers.length > XLSX_LIMITS.columns) {
    return {
      ok: false,
      reason: "excel_too_large",
      message: `A sheet holds at most ${XLSX_LIMITS.columns} columns, this export needs ${exported.headers.length}. Export as CSV instead: CSV files have no size limit.`,
    };
  }

  const fileName = getResponsesFileName(survey.name || "", plan.format);
  // The first batch is read before the response starts, so a database error there is an error response.
  const batches = await primed(abortableBatches(exported.rows(), signal), survey.id);
  const file =
    plan.format === "xlsx"
      ? standardXlsxStream(exported.headers, batches)
      : standardCsvStream(exported.headers, batches);
  const body = plan.zip ? createSingleFileZip(fileName, file) : file;
  return {
    ok: true,
    response: new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, {
      headers: downloadHeaders(plan, plan.zip ? fileName.replace(/\.csv$/, ".zip") : fileName),
    }),
  };
};

/**
 * The file of an export, as a download. The Standard export streams, Excel included, and its bytes are
 * pinned (ENG-6779). An Analysis export streams when it can: the CSV and the zip hold one batch of rows in
 * memory; only its Excel is built whole.
 */
export const buildExportResponse = async ({
  survey,
  plan,
  filter,
  includeLowQuality = plan.kind === "standard",
  excludedColumns = [],
  isQuotasAllowed,
  timeZone,
  signal,
}: {
  survey: TSurvey;
  plan: TExportPlan;
  filter?: TResponseFilterCriteria;
  includeLowQuality?: boolean;
  /** Include columns groups switched off. */
  excludedColumns?: readonly string[];
  isQuotasAllowed: boolean;
  timeZone: string;
  signal: AbortSignal;
}): Promise<TExportResult> => {
  if (plan.kind === "standard") {
    return buildStandardResponse({
      survey,
      plan,
      filter,
      includeLowQuality,
      excludedColumns,
      isQuotasAllowed,
      signal,
    });
  }

  const exported = withoutColumnGroups(
    stopWhenAborted(
      await openAnalysisExport({
        surveyId: survey.id,
        filter,
        includeLowQuality,
        answers: plan.display,
        multiSelect: plan.multiSelect,
        fields: ANALYSIS_EXPORT_FIELDS,
        isQuotasAllowed,
        timeZone,
      }),
      signal
    ),
    excludedColumns
  );
  if (exported.columns.length === 0) return NO_COLUMNS;
  const headers = downloadHeaders(plan, buildExportFileName(survey.name, plan));

  if (plan.output === "xlsx") {
    try {
      const workbook = await buildAnalysisWorkbook(exported, {
        display: plan.display,
        questions: plan.questions,
        timeZone,
        include: plan.include,
        maxCells: EXCEL_EXPORT_MAX_CELLS,
      });
      return { ok: true, response: new Response(new Uint8Array(workbook), { headers }) };
    } catch (error) {
      if (error instanceof XlsxLimitError) {
        return {
          ok: false,
          reason: "excel_too_large",
          message: `${error.message}. Export as CSV instead: CSV files have no size limit.`,
        };
      }
      throw error;
    }
  }

  if (plan.output === "zip") {
    const archive = createAnalysisZip(exported, {
      display: plan.display,
      questions: plan.questions,
      timeZone,
      include: plan.include,
    });
    return {
      ok: true,
      response: new Response(Readable.toWeb(archive) as ReadableStream<Uint8Array>, { headers }),
    };
  }

  // `csv`: one data table, Code only or Text only (Text and code is always a zip).
  return {
    ok: true,
    response: new Response(
      streamAnalysisCsv(exported, plan.display === "text" ? "text" : "codes", plan.questions),
      {
        headers,
      }
    ),
  };
};
