import type { TFunction } from "i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { extractCompleteRecallIds, getRecallItemLabel } from "@/lib/utils/recall";
import { createReservedFieldLabeler } from "@/modules/embedded-data/lib/field-display";
import type { TTranslationsIssue, TTranslationsPreviewChange } from "./types";

/** How the translations preview words and filters its report (ENG-4009). */

/**
 * Names a recalled item as the editor does (`@Label`), resolving each id once: a large upload can drop the
 * same recall in thousands of cells, and each lookup walks the survey.
 */
export const createRecallNamer = (survey: TSurvey, t: TFunction): ((id: string) => string) => {
  const names = new Map<string, string>();
  return (id) => {
    let name = names.get(id);
    if (name === undefined) {
      name = getRecallItemLabel(id, survey, "default", createReservedFieldLabeler(t)) ?? id;
      names.set(id, name);
    }
    return name;
  };
};

/**
 * Recalling less than the source is allowed, but deleting a token is the easy mistake in a spreadsheet and
 * quietly turns the personalization off in that language: name the recalls a translation drops.
 */
export const droppedRecallIssue = (
  change: TTranslationsPreviewChange,
  sourceRecalls: ReadonlySet<string>,
  nameRecall: (id: string) => string
): TTranslationsIssue | null => {
  const kept = new Set(extractCompleteRecallIds(change.next));
  const dropped = [...sourceRecalls].filter((id) => !kept.has(id));
  if (dropped.length === 0) return null;
  return {
    code: "recall_dropped",
    severity: "info",
    row: change.row,
    locator: change.locator,
    language: change.language,
    params: {
      recalls: dropped.map((id) => `@${nameRecall(id)}`).join(", "),
    },
  };
};

/** Issues about how a cell was cleaned before it was applied: they only matter for a cell that is applied. */
const CLEANED_CELL_CODES = new Set<TTranslationsIssue["code"]>([
  "formatting_stripped",
  "script_stripped",
  "link_stripped",
  "markup_escaped",
]);

/**
 * Drop the cleaning notes of cells that change nothing (unchanged, skipped, or empty): the preview lists them
 * under the cells it applies, so a note without its change would read as if something had been applied.
 */
export const keepCleanedIssuesOfChanges = (
  issues: TTranslationsIssue[],
  changes: readonly TTranslationsPreviewChange[]
): TTranslationsIssue[] => {
  const changed = new Set(changes.map(({ row, column }) => `${row}\u0000${column}`));
  return issues.filter(
    (issue) =>
      !CLEANED_CELL_CODES.has(issue.code) ||
      issue.row === undefined ||
      changed.has(`${issue.row}\u0000${issue.language ?? ""}`)
  );
};

/**
 * When the survey's default language changed since the download, the file's Info sheet, its default column
 * and the column of the new default all disagree with the survey. One message says so; the three it would
 * otherwise show name file internals.
 */
export const collapseDefaultLanguageIssues = (issues: TTranslationsIssue[]): TTranslationsIssue[] =>
  issues.filter(
    (issue) =>
      !(issue.code === "info_mismatch" && issue.params?.field === "default") &&
      !(issue.code === "language_skipped" && issue.params?.reason === "survey_default")
  );
