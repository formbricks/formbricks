"use client";

import type { TFunction } from "i18next";
import { AlertTriangleIcon, CheckIcon, InfoIcon, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TTranslationsPreview } from "@/modules/survey/translations-excel/preview";
import type { TTranslationsIssue } from "@/modules/survey/translations-excel/types";
import {
  type TTranslationsIssueGroup,
  describeQuestion,
  getTranslationsIssueGroup,
} from "../lib/translations-display";
import { getTranslationsIssueLine } from "../lib/translations-report";

const ISSUE_LIMIT = 100;

/** How the dialog names things: questions from the survey the preview was built from, languages by name. */
export type TPreviewNaming = {
  survey: TSurvey;
  nameLanguage: (code: string) => string;
};

/** A question is named in a report line by its words in the editor, not by its id. */
const nameIssueElement = (issue: TTranslationsIssue, survey: TSurvey, t: TFunction): TTranslationsIssue => {
  const elementId = issue.params?.elementId;
  if (typeof elementId !== "string") return issue;
  const element = survey.blocks.flatMap((block) => block.elements).find(({ id }) => id === elementId);
  return element
    ? { ...issue, params: { ...issue.params, elementId: describeQuestion(element, survey, t) } }
    : issue;
};

const ISSUE_SECTIONS: {
  group: Exclude<TTranslationsIssueGroup, "hidden">;
  /** A literal `t()` call per section, so the translation scanner sees each key. */
  title: (t: TFunction) => string;
  testId: string;
  Icon: LucideIcon;
  iconClassName: string;
}[] = [
  {
    group: "skipped",
    title: (t) => t("workspace.surveys.translations.import.skipped_title"),
    testId: "translations-import-skipped",
    Icon: AlertTriangleIcon,
    iconClassName: "text-amber-600",
  },
  {
    group: "applied",
    title: (t) => t("workspace.surveys.translations.import.applied_title"),
    testId: "translations-import-applied",
    Icon: CheckIcon,
    iconClassName: "text-slate-500",
  },
  {
    group: "check",
    title: (t) => t("workspace.surveys.translations.import.check_title"),
    testId: "translations-import-check",
    Icon: AlertTriangleIcon,
    iconClassName: "text-amber-600",
  },
  {
    group: "unchanged",
    title: (t) => t("workspace.surveys.translations.import.notes_title"),
    testId: "translations-import-notes",
    Icon: InfoIcon,
    iconClassName: "text-slate-400",
  },
];

/**
 * The report, by what happened: cells that did not come in, cells that came in after being cleaned, what to
 * check before Save, and languages left as they are.
 */
export const TranslationsIssueSections = ({
  preview,
  naming,
}: Readonly<{ preview: TTranslationsPreview; naming: TPreviewNaming }>) => {
  const { t } = useTranslation();
  return (
    <>
      {ISSUE_SECTIONS.map(({ group, title, testId, Icon, iconClassName }) => {
        // In file order: the server's read issues come before the preview's, so sort by row.
        const issues = preview.issues
          .filter(({ code }) => getTranslationsIssueGroup(code) === group)
          .sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
        if (issues.length === 0) return null;
        return (
          <section key={group} className="space-y-1" data-testid={testId}>
            <h4 className="font-medium text-slate-800">{title(t)}</h4>
            <ul className="space-y-1">
              {issues.slice(0, ISSUE_LIMIT).map((issue, index) => (
                <li
                  key={`${issue.code}-${issue.row ?? ""}-${issue.language ?? ""}-${index}`}
                  className="flex items-start gap-2 text-xs text-slate-600">
                  <Icon className={`mt-0.5 size-3.5 shrink-0 ${iconClassName}`} aria-hidden />
                  <span>
                    {getTranslationsIssueLine(
                      nameIssueElement(issue, naming.survey, t),
                      t,
                      naming.nameLanguage
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {issues.length > ISSUE_LIMIT ? (
              <p className="text-xs text-slate-500">
                {t("workspace.surveys.translations.import.flagged_more", {
                  count: issues.length - ISSUE_LIMIT,
                })}
              </p>
            ) : null}
          </section>
        );
      })}
    </>
  );
};
