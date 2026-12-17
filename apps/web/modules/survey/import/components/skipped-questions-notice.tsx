"use client";

import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getSkippedQuestionItem } from "@/modules/survey/import/lib/skipped-questions";
import {
  forgetSkippedQuestions,
  getStoredSkippedQuestions,
  readSkippedQuestionsSnapshot,
  subscribeToSkippedQuestions,
  toSkippedQuestionIssue,
} from "@/modules/survey/import/lib/skipped-questions-store";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";

type SkippedQuestionsNoticeProps = {
  surveyId: string;
  className?: string;
};

/**
 * The questions the import of this survey skipped (ENG-7429), listed in the editor until dismissed, so
 * they can be added by hand while editing: each by the number or label the file gives it, the start of
 * its text and why it was skipped. Shows nothing for a survey whose import skipped none, or that was not
 * imported in this browser. Every label and text is from the user's file: rendered as text only.
 */
export const SkippedQuestionsNotice = ({ surveyId, className }: Readonly<SkippedQuestionsNoticeProps>) => {
  const { t } = useTranslation();
  // The server has no list: the client reads it after hydration, so the editor never flashes one.
  const snapshot = useSyncExternalStore(
    subscribeToSkippedQuestions,
    readSkippedQuestionsSnapshot,
    () => null
  );
  const stored = getStoredSkippedQuestions(snapshot, surveyId);
  if (!stored) return null;

  const items = stored.questions.map((question) =>
    getSkippedQuestionItem(toSkippedQuestionIssue(question), t)
  );

  return (
    <Alert variant="warning" alertRole="note" className={className} data-testid="import-skipped-questions">
      <AlertTitle>
        {t("workspace.surveys.import.skipped_list.title", {
          count: stored.count,
          fileName: stored.fileName,
        })}
      </AlertTitle>
      <AlertDescription className="col-span-2 space-y-2">
        <p className="text-slate-700">{t("workspace.surveys.import.skipped_list.description")}</p>
        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200 bg-white">
          {items.map((item, index) => (
            <li
              // Two skipped questions can share a label and a text, so the position is part of the key.
              key={`${item.label ?? ""}-${index}`}
              className="flex flex-col gap-0.5 px-3 py-2 text-xs text-slate-600">
              <span className="flex flex-wrap items-baseline gap-x-2">
                {item.label ? <span className="font-semibold text-slate-900">{item.label}</span> : null}
                {item.text ? (
                  <span className="text-slate-800">
                    {t("workspace.surveys.import.report.subject_text", { text: item.text })}
                  </span>
                ) : null}
                {item.place ? <span className="text-slate-500">{item.place}</span> : null}
              </span>
              <span>{item.reason}</span>
            </li>
          ))}
        </ul>
        <Button type="button" variant="secondary" size="sm" onClick={() => forgetSkippedQuestions(surveyId)}>
          {t("workspace.surveys.import.skipped_list.dismiss")}
        </Button>
      </AlertDescription>
    </Alert>
  );
};
