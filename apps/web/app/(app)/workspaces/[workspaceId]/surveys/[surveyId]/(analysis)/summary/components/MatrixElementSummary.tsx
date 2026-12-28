"use client";

import { useTranslation } from "react-i18next";
import { type TI18nString } from "@formbricks/types/i18n";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyElementSummaryMatrix } from "@formbricks/types/surveys/types";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { ElementSummaryHeader } from "./ElementSummaryHeader";
import { OptionBaseNote } from "./OptionBaseNote";
import { UnmappedValuesNote } from "./UnmappedValuesNote";

interface MatrixElementSummaryProps {
  readonly elementSummary: TSurveyElementSummaryMatrix;
  readonly survey: TSurvey;
  readonly setFilter: (
    elementId: string,
    label: TI18nString,
    elementType: TSurveyElementTypeEnum,
    filterValue: string,
    filterComboBoxValue?: string | string[]
  ) => void;
}

export const MatrixElementSummary = ({ elementSummary, survey, setFilter }: MatrixElementSummaryProps) => {
  const { t } = useTranslation();
  const getOpacityLevel = (percentage: number): string => {
    const parsedPercentage = percentage;
    const opacity = parsedPercentage * 0.75 + 15;
    return (opacity / 100).toFixed(2);
  };

  const getTooltipContent = (label?: string, percentage?: number, totalResponsesForRow?: number): string => {
    if (label) {
      return label;
    } else if (percentage !== undefined && totalResponsesForRow !== undefined) {
      return t("common.count_responses", { count: Math.round((percentage / 100) * totalResponsesForRow) });
    }
    return "";
  };

  const columns = elementSummary.data[0] ? elementSummary.data[0].columnPercentages.map((c) => c.column) : [];

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <ElementSummaryHeader elementSummary={elementSummary} survey={survey} />
      <div className="overflow-x-auto p-6">
        {/* Summary Table  */}
        <table className="mx-auto border-collapse cursor-default text-left">
          <thead>
            <tr>
              {/* eslint-disable-next-line jsx-a11y/control-has-associated-label -- empty corner above the row labels */}
              <th className="p-4 pt-0 pb-3 font-medium text-slate-400 dark:border-slate-600 dark:text-slate-200"></th>
              {columns.map((column) => (
                <th key={column} className="text-center font-medium">
                  <TooltipRenderer tooltipContent={getTooltipContent(column)} shouldRender={true}>
                    <p className="max-w-40 overflow-hidden text-ellipsis whitespace-nowrap">{column}</p>
                  </TooltipRenderer>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {elementSummary.data.map(({ rowLabel, columnPercentages, shownCount, hidden }, rowIndex) => (
              <tr key={rowLabel}>
                <td className="max-w-60 overflow-hidden p-4 text-ellipsis whitespace-nowrap">
                  <TooltipRenderer tooltipContent={getTooltipContent(rowLabel)} shouldRender={true}>
                    <p className="max-w-40 overflow-hidden text-ellipsis whitespace-nowrap">{rowLabel}</p>
                  </TooltipRenderer>
                  <OptionBaseNote
                    shownCount={shownCount}
                    base={elementSummary.responseCount}
                    hidden={hidden}
                  />
                </td>
                {columnPercentages.map(({ column, percentage }) => (
                  <td
                    key={column}
                    className="text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    <TooltipRenderer
                      shouldRender={true}
                      tooltipContent={getTooltipContent(
                        undefined,
                        percentage,
                        elementSummary.data[rowIndex].totalResponsesForRow
                      )}>
                      <button
                        type="button"
                        style={{ backgroundColor: `rgba(0,196,184,${getOpacityLevel(percentage)})` }}
                        className="m-1 flex h-full w-40 cursor-pointer items-center justify-center rounded-sm p-4 text-sm text-slate-950 hover:outline-brand-dark hover:outline-solid"
                        onClick={() =>
                          setFilter(
                            elementSummary.element.id,
                            elementSummary.element.headline,
                            elementSummary.element.type,
                            rowLabel,
                            column
                          )
                        }>
                        {percentage}
                      </button>
                    </TooltipRenderer>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <UnmappedValuesNote count={elementSummary.unmappedCount} className="mt-4" />
      </div>
    </div>
  );
};
