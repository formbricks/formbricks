"use client";

import { useTranslation } from "react-i18next";
import type { TV3InvalidParam } from "@/modules/api/lib/v3-client";
import { describeFieldProblemTarget } from "@/modules/survey/import/lib/field-problem-target";
import { getSurveyImportFieldProblemHeadline } from "@/modules/survey/import/lib/import-errors";

/** At most this many problems are listed; the rest are counted in one more line. */
const MAX_LISTED_PROBLEMS = 10;

type ImportFieldProblemsProps = {
  problems: readonly Pick<TV3InvalidParam, "name" | "reason" | "code">[];
  testId?: string;
  /**
   * The survey the paths point into: the uploaded file's, or the reviewed draft an Update sends. With it,
   * each problem names its question and option by their text; without it, only what is wrong.
   */
  survey?: unknown;
};

/**
 * The fields the server refused, from a file the import could not read or a Match the Update would
 * refuse. Each says what is wrong in the user's language and names the question and option by their text
 * (ENG-7067). The field's path and the server's English reason, with its ids, stay under a collapsed
 * "Technical details": the detail a user pastes back to an AI assistant to fix the file.
 *
 * Paths, reasons and texts come from the user's file: rendered as text only.
 */
export const ImportFieldProblems = ({ problems, testId, survey }: Readonly<ImportFieldProblemsProps>) => {
  const { t, i18n } = useTranslation();
  if (problems.length === 0) return null;

  const shown = problems.slice(0, MAX_LISTED_PROBLEMS);
  const unlisted = problems.length - shown.length;

  return (
    <ul className="mt-1 list-disc space-y-1 pl-4" data-testid={testId}>
      {shown.map((problem, index) => {
        const target = describeFieldProblemTarget(problem.name, survey, i18n.language, t);
        return (
          <li key={`${problem.name}-${index}`} className="break-words">
            {getSurveyImportFieldProblemHeadline(problem.code, t)}
            {target ? <span className="block text-xs">{target}</span> : null}
            <details className="text-xs">
              <summary className="w-fit cursor-pointer underline-offset-2 select-none hover:underline">
                {t("workspace.surveys.import.errors.technical_details")}
              </summary>
              <code className="block">{problem.name}</code>
              <span className="block">{problem.reason}</span>
            </details>
          </li>
        );
      })}
      {unlisted > 0 ? (
        <li>{t("workspace.surveys.import.errors.more_problems", { count: unlisted })}</li>
      ) : null}
    </ul>
  );
};
