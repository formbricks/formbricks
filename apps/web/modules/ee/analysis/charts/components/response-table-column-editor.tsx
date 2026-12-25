"use client";

import { ArrowLeftIcon, ArrowRightIcon, PencilIcon } from "lucide-react";
import { type SubmitEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH,
  MAX_RESPONSE_TABLE_QUESTIONS,
  type TResponseTableColumn,
  type TResponseTableQuestion,
} from "@/modules/ee/analysis/lib/response-table/query";
import { Button } from "@/modules/ui/components/button";
import { FormDescription } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface ResponseTableColumnEditorProps {
  column: TResponseTableColumn;
  /** What the column is called now: its own name, or its field's. */
  shownName: string;
  /** The dataset's questions; the picker offers those with the column's type of answer. */
  questions: readonly TResponseTableQuestion[];
  isFirst: boolean;
  isLast: boolean;
  onSave: (column: TResponseTableColumn) => void;
  onMove: (by: -1 | 1) => void;
}

/** The ✎ on a column's chip: its name, the questions an answer column combines, and its place in the table. */
export function ResponseTableColumnEditor({
  column,
  shownName,
  questions,
  isFirst,
  isLast,
  onSave,
  onMove,
}: Readonly<ResponseTableColumnEditorProps>) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [questionIds, setQuestionIds] = useState<string[]>([]);
  const isAnswer = column.type === "answer";
  // A field can go without a name of its own; an answer column cannot, and needs a question to show.
  const canSave = !isAnswer || (name.trim() !== "" && questionIds.length > 0);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setName(shownName);
      setQuestionIds(isAnswer ? column.questionIds : []);
    }
    setOpen(next);
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Portalled, but React bubbles a submit to the dialog's own form.
    event.stopPropagation();
    if (!canSave) return;
    const label = name.trim();
    if (isAnswer) {
      onSave({ ...column, label, questionIds });
    } else {
      const { label: _label, ...field } = column;
      onSave(label === "" || (label === shownName && !column.label) ? field : { ...field, label });
    }
    setOpen(false);
  };

  const questionOptions = isAnswer
    ? [
        ...questions
          .filter(({ answerType }) => answerType === column.answerType)
          .map((question) => ({
            value: question.id,
            label: question.label,
            description: question.surveyNames.join(", "),
          })),
        // A question deleted since: still in the column, so it can be taken out.
        ...column.questionIds
          .filter((questionId) => !questions.some((question) => question.id === questionId))
          .map((questionId) => ({ value: questionId, label: questionId })),
      ]
    : [];

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        aria-label={t("workspace.analysis.charts.response_table_edit_column", { column: shownName })}
        className="ring-offset-background ml-1 rounded-full outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
        // As on an embedded field's chip: the chip list cancels Enter before it clicks, and takes focus.
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            handleOpenChange(true);
          }
        }}
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}>
        <PencilIcon className="text-muted-foreground hover:text-foreground size-3" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80" onKeyDown={(event) => event.stopPropagation()}>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <Label htmlFor={`${id}-name`}>{t("workspace.analysis.charts.response_table_column_name")}</Label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {isAnswer && (
            <div className="space-y-1">
              <Label>{t("common.questions")}</Label>
              <FormDescription>
                {t("workspace.analysis.charts.response_table_questions_help")}
              </FormDescription>
              <MultiSelect
                label={t("common.questions")}
                options={questionOptions}
                value={questionIds}
                onChange={setQuestionIds}
                placeholder={t("workspace.analysis.charts.response_table_questions_placeholder")}
                maxSelected={MAX_RESPONSE_TABLE_QUESTIONS}
                emptyMessage={t("workspace.analysis.charts.response_table_no_matching_questions")}
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1">
              <TooltipRenderer tooltipContent={t("workspace.analysis.charts.response_table_move_left")}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isFirst}
                  aria-label={t("workspace.analysis.charts.response_table_move_left")}
                  onClick={() => onMove(-1)}>
                  <ArrowLeftIcon />
                </Button>
              </TooltipRenderer>
              <TooltipRenderer tooltipContent={t("workspace.analysis.charts.response_table_move_right")}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isLast}
                  aria-label={t("workspace.analysis.charts.response_table_move_right")}
                  onClick={() => onMove(1)}>
                  <ArrowRightIcon />
                </Button>
              </TooltipRenderer>
            </div>
            <Button type="submit" size="sm" disabled={!canSave}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
