"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import type { FeedbackRecordData } from "@/modules/hub/types";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { resolveFeedbackDisplayText } from "../lib/utils";
import { TranslatedBadge } from "./translated-badge";

// resolvedText (translation-preferred) is computed once by the caller; null falls through to other types.
const formatValue = (
  record: FeedbackRecordData,
  resolvedText: string | null,
  t: TFunction,
  locale: string
): string => {
  if (resolvedText != null) return resolvedText;
  if (record.value_number != null) return String(record.value_number);
  if (record.value_boolean != null) return record.value_boolean ? t("common.yes") : t("common.no");
  if (record.value_date != null) return formatDateForDisplay(new Date(record.value_date), locale);
  return "—";
};

export const RecordValueCell = ({
  record,
  locale,
}: Readonly<{ record: FeedbackRecordData; locale: string }>) => {
  const { t } = useTranslation();
  const { text, isTranslated, original, langKey } = resolveFeedbackDisplayText(record);
  const value = formatValue(record, text, t, locale);
  return (
    <div className="flex min-w-0 items-center gap-1.5" title={value}>
      {value.length > 60 ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="block min-w-0 cursor-default truncate">{value}</span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-sm whitespace-pre-wrap">
              {value}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : (
        <span className="block min-w-0 truncate">{value}</span>
      )}
      {isTranslated && <TranslatedBadge langKey={langKey} original={original} locale={locale} />}
    </div>
  );
};
