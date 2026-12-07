"use client";

import { FileDigitIcon, FileType2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TResponseVariables } from "@formbricks/types/responses";
import { displayEmbeddedFieldValue } from "@/modules/embedded-data/lib/value-display";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { useViewerTimeZone } from "@/modules/ui/hooks/use-viewer-time-zone";

interface ResponseVariablesProps {
  /** The survey's computed Embedded Data fields, resolved through `getSurveyEmbeddedFields`. */
  variables: TLinkedEmbeddedField[];
  variablesData: TResponseVariables;
}

export const ResponseVariables = ({ variables, variablesData }: Readonly<ResponseVariablesProps>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const timeZone = useViewerTimeZone();
  return (
    <div className="mt-6 flex flex-col gap-6">
      {variables.map(({ field, link }) => {
        // A date field set by now() keeps its time (P65); the stored value is the tooltip. A true/false
        // field (ENG-6973) reads true / false.
        const shown = displayEmbeddedFieldValue(
          variablesData[link.storageKey],
          field.dataType,
          locale,
          timeZone
        );
        if (shown === null) return null;
        return (
          <div key={link.storageKey}>
            <div className="flex gap-x-2 text-sm text-slate-500">
              <p>{field.name}</p>
              <div className="flex items-center gap-x-2 rounded-full bg-slate-100 px-2">
                <TooltipProvider delayDuration={50}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {field.dataType === "number" ? (
                        <FileDigitIcon className="size-4" />
                      ) : (
                        <FileType2Icon className="size-4" />
                      )}
                    </TooltipTrigger>
                    <TooltipContent className="max-w-[300px]" side="top">
                      {t("common.variable")}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>
            <p className="ph-no-capture mt-2 font-semibold text-slate-700" title={shown.title}>
              {shown.text}
            </p>
          </div>
        );
      })}
    </div>
  );
};
