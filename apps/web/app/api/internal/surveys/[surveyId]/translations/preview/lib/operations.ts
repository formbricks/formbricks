import "server-only";
import { logger } from "@formbricks/logger";
import { isClientAbort } from "@/app/api/internal/lib/ai-stream-errors";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import {
  problemInternalError,
  problemUnprocessableContent,
  problemUnsupportedMediaType,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getAuthorizedV3Survey } from "@/app/api/v3/surveys/authorization";
import { AVAILABLE_LOCALES, DEFAULT_LOCALE } from "@/lib/constants";
import { toDisplayFileName } from "@/lib/utils/display-file-name";
import { getTranslate } from "@/lingodotdev/server";
import { toRefusalResponse } from "@/modules/survey/import/core/errors";
import { createSlicer } from "@/modules/survey/import/core/event-loop";
import { openSurveyFileUpload } from "@/modules/survey/import/core/open-file-upload";
import { readingOrThrow } from "@/modules/survey/import/core/read-upload";
import { readSurveyImportUploadAs } from "@/modules/survey/import/core/upload-thread";
import { documentLimitExceeded } from "@/modules/survey/import/document/errors";
import { SURVEY_IMPORT_DEADLINE_MS } from "@/modules/survey/import/limits";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { clipEcho } from "@/modules/survey/translations-excel/format";
import { isRichTextLocator } from "@/modules/survey/translations-excel/locator";
import { sanitizeTranslationCell } from "@/modules/survey/translations-excel/sanitize";
import type {
  TTranslationsFileReason,
  TTranslationsIssue,
  TTranslationsPreviewRead,
  TTranslationsRead,
  TTranslationsSanitizedRow,
} from "@/modules/survey/translations-excel/types";

const OPERATION = "surveys.translations.preview";

const INVALID_FILE_MESSAGES: Record<
  Exclude<TTranslationsFileReason, "not_translations" | "survey_export">,
  string
> = {
  missing_default:
    "The file has no default-language column. Mark one language header with “— default” and try again.",
  duplicate_default: "The file marks more than one language column as the default. Keep one and try again.",
  no_language_columns:
    "The file has no language column Formbricks can read besides the default one. Check the headers or add a column.",
  duplicate_locator: "The file has more than one Locator column. Keep one and try again.",
  duplicate_language: "The file has more than one column for the same language. Keep one and try again.",
  missing_locator: "The file has no Locator column. Download the translations file again.",
  missing_sheet:
    "The file's translations sheet could not be found. Keep the sheet name or download the file again.",
  no_data: "The file has no translation rows.",
  too_large: "The file's cells hold more text than a survey can. Export the survey again and use that file.",
  unreadable: "The file could not be read as an Excel workbook.",
};

const invalidFile = (
  requestId: string,
  instance: string,
  reason: Exclude<TTranslationsFileReason, "not_translations" | "survey_export">
) =>
  problemUnprocessableContent(requestId, INVALID_FILE_MESSAGES[reason], {
    instance,
    code: "translations_file_invalid",
    invalid_params: [
      {
        name: "file",
        reason: "The file is not a valid translations workbook.",
        identifier: reason,
      },
    ],
  });

/**
 * The number of per-cell warnings one preview may carry. A maximum-size file can hold a quarter of a
 * million cells, each with a warning; the preview shows the first hundred, so the rest is response bulk
 * no one reads. The changes themselves are not capped: every applied cell is in `rows`.
 */
const MAX_REPORTED_ISSUES = 20_000;

const sanitizeRow = async ({
  row,
  issues,
  allowExternalUrls,
  slice,
}: {
  row: TTranslationsRead["rows"][number];
  issues: TTranslationsIssue[];
  allowExternalUrls: boolean;
  /** Yields the event loop; a wide row can hold a hundred cells, each its own sanitizer pass. */
  slice: () => Promise<void>;
}): Promise<TTranslationsSanitizedRow> => {
  const cells: TTranslationsSanitizedRow["cells"] = {};
  const isRichText = isRichTextLocator(row.locator);
  // Warnings name the row; the locator is only echoed clipped, or one long id would be repeated into
  // thousands of warnings.
  const locator = clipEcho(row.locator);
  for (const [code, raw] of row.cells) {
    // An empty cell leaves its text as it is: nothing to sanitize, and nothing to warn about.
    // `sanitizeTranslationCell` returns early for it too; this check also spares the cell a slice.
    if (raw.trim() === "") {
      cells[code] = { raw: "" };
      continue;
    }
    await slice();
    const sanitized = sanitizeTranslationCell({ raw, isRichText, allowExternalUrls });
    if ("tooLong" in sanitized) {
      // One cell past the reader's budget (a long rich text with many tags, or a cell the export cut)
      // leaves the rest of the workbook readable: skip that cell and say so, rather than refusing the file.
      if (issues.length < MAX_REPORTED_ISSUES) {
        issues.push({ code: "cell_too_long", severity: "warning", row: row.row, locator, language: code });
      }
      continue;
    }
    cells[code] = sanitized.value === raw ? { raw } : { raw, value: sanitized.value };
    for (const issue of sanitized.issues) {
      if (issues.length >= MAX_REPORTED_ISSUES) break;
      issues.push({ ...issue, row: row.row, locator, language: code });
    }
  }
  return { row: row.row, locator: row.locator, cells };
};

/**
 * Sanitize every cell of a parsed workbook. DOMPurify is synchronous and costs a fraction of a
 * millisecond per short cell, more for markup and one more pass for a link; a file at the limits can
 * hold a quarter of a million cells, and one cell at the parse limits took tens of milliseconds. Yield
 * between cells and stop at the import's deadline, so one upload cannot hold the pod's event loop or a
 * concurrency slot for an unbounded time.
 */
const sanitizeReadRows = async ({
  read,
  allowExternalUrls,
  signal,
}: {
  read: TTranslationsRead;
  allowExternalUrls: boolean;
  signal: AbortSignal;
}): Promise<{ rows: TTranslationsSanitizedRow[]; issues: TTranslationsIssue[] }> => {
  const issues = [...read.issues];
  const rows: TTranslationsSanitizedRow[] = [];
  const slice = createSlicer(signal);
  const deadline = performance.now() + SURVEY_IMPORT_DEADLINE_MS;
  for (const row of read.rows) {
    await slice();
    if (performance.now() > deadline) {
      throw documentLimitExceeded("text_size", "file", "Reading the file's cells took too long.");
    }
    rows.push(await sanitizeRow({ row, issues, allowExternalUrls, slice }));
  }
  return { rows, issues };
};

/**
 * `POST /api/internal/surveys/{surveyId}/translations/preview` (ENG-4009): parse one translations
 * workbook in the upload's worker, sanitize its cells, and return what the editor needs to preview.
 *
 * Nothing is written: Apply happens in the editor against `localSurvey`, and Save stores the survey. The
 * route only checks that the caller may write the survey, that the file is this survey's when its Info
 * sheet says so, and that every cell is safe to put into the editor.
 */
export async function previewTranslationsOperation({
  req,
  surveyId,
  file,
  authentication,
  requestId,
  instance,
}: {
  req: Request;
  surveyId: string;
  file: File;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
}): Promise<Response> {
  const log = logger.withContext({ requestId, surveyId, operation: OPERATION });
  let workspaceId: string | undefined;

  try {
    const { survey, authResult, response } = await getAuthorizedV3Survey({
      surveyId,
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });
    if (response) {
      log.warn({ statusCode: response.status }, "Translations file not accessible");
      return response;
    }
    workspaceId = survey.workspaceId;

    const fileName = toDisplayFileName(file.name);
    const upload = await openSurveyFileUpload(file, req.signal);
    try {
      if (upload.type !== "xlsx") {
        return problemUnsupportedMediaType(requestId, "The translations upload reads .xlsx files only.", {
          instance,
          acceptPost: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
      }

      const spreadsheet = await readSurveyImportUploadAs(upload, "xlsx", fileName);
      const translations = readingOrThrow(spreadsheet.translations);

      if (translations.status === "not_translations") {
        return problemUnprocessableContent(
          requestId,
          translations.reason === "survey_export"
            ? "This is a survey Excel export, not a translations file."
            : "This workbook is not a translations file.",
          {
            instance,
            code:
              translations.reason === "survey_export"
                ? "translations_file_is_survey_export"
                : "translations_file_not_recognized",
          }
        );
      }
      if (translations.status === "invalid") {
        return invalidFile(requestId, instance, translations.reason);
      }

      const read = translations.read;
      if (read.info?.surveyId && read.info.surveyId !== surveyId) {
        return problemUnprocessableContent(
          requestId,
          "This translations file was exported from another survey.",
          { instance, code: "translations_file_from_another_survey" }
        );
      }

      const allowExternalUrls = await getExternalUrlsPermission(authResult.organizationId);
      const fileLocale = AVAILABLE_LOCALES.find((locale) => locale === read.info?.locale) ?? DEFAULT_LOCALE;
      const translate = await getTranslate(fileLocale);
      const truncatedSuffix = translate("workspace.surveys.export.excel.truncated");
      // In the file's locale: an unset Other placeholder's cell carries the exporting editor's fallback, and
      // the preview tells that echo apart from a source edit by comparing it with this string.
      const fallbackDefault = translate("workspace.surveys.edit.please_specify");
      const { rows, issues } = await sanitizeReadRows({
        read,
        allowExternalUrls,
        signal: req.signal,
      });

      const preview: TTranslationsPreviewRead = {
        languages: read.languages,
        rows,
        info: read.info,
        issues,
        truncatedSuffix,
        fallbackDefault,
      };
      log.info({ statusCode: 200, workspaceId }, "Translations file parsed");
      return successResponse(preview, { requestId, cache: "private, no-store" });
    } finally {
      upload.close();
    }
  } catch (error) {
    if (isClientAbort(req.signal)) return new Response(null, { status: 499 });
    const refusal = toRefusalResponse(error, requestId, instance);
    if (refusal) return refusal;
    log.error(
      { ...loggableError(error), workspaceId, statusCode: 500 },
      "Translations file could not be read"
    );
    return problemInternalError(requestId, undefined, instance);
  }
}
