import { Languages } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { getEnabledLanguages } from "@/lib/i18n/utils";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

interface LanguageDropdownProps {
  readonly survey: TSurvey;
  readonly setLanguage: (language: string) => void;
  readonly locale: TUserLocale;
}

export const LanguageDropdown = ({ survey, setLanguage, locale }: LanguageDropdownProps) => {
  const { t } = useTranslation();
  const enabledLanguages = getEnabledLanguages(survey.languages ?? []);

  if (enabledLanguages.length <= 1) {
    return null;
  }

  return (
    <DropdownMenu>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" aria-label={t("common.select_language")}>
                <Languages className="size-5" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("common.select_language")}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent
        className="max-h-64 max-w-48 overflow-auto bg-slate-900 p-1 text-sm text-white"
        align="start">
        {enabledLanguages.map((surveyLanguage) => (
          <DropdownMenuItem
            key={surveyLanguage.language.code}
            className="w-full truncate rounded-md p-2 text-start text-white hover:cursor-pointer hover:bg-slate-700 focus:bg-slate-700"
            onSelect={() => setLanguage(surveyLanguage.language.code)}>
            {getLanguageLabel(surveyLanguage.language.code, locale)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
