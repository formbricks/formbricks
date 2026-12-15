"use client";

import { motion } from "framer-motion";
import { ExpandIcon, GlobeIcon, ShrinkIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { getFullScreenPreviewStyles } from "../lib/utils";

/** The preview's frame and the backdrop behind it, which grow to cover the viewport in full-screen preview. */
export const FullScreenFrame = ({
  isFullScreen,
  children,
}: Readonly<{ isFullScreen: boolean; children: ReactNode }>) => {
  const fullScreenPreviewStyles = getFullScreenPreviewStyles(isFullScreen);
  return (
    <>
      <motion.div
        className={cn(
          "z-50 flex h-full w-fit items-center justify-center",
          isFullScreen && "h-full w-full bg-zinc-500/50 backdrop-blur-md"
        )}
        style={fullScreenPreviewStyles.backdrop}
        transition={{
          ease: "easeInOut",
          delay: 1.5,
        }}
      />
      <motion.div
        layout
        style={fullScreenPreviewStyles.frame}
        transition={{
          duration: 0.8,
          ease: "easeInOut",
          type: "spring",
        }}
        className={cn(
          "relative z-50 flex h-[95%] w-full items-center justify-center overflow-hidden rounded-lg border border-slate-300",
          isFullScreen && "absolute z-50 h-[95%] w-[95%]"
        )}>
        {children}
      </motion.div>
    </>
  );
};

// The full-screen toggle in the window bar; it took over the green dot's job and label.
export const FullScreenToggle = ({
  isFullScreen,
  onToggle,
}: Readonly<{ isFullScreen: boolean; onToggle: () => void }>) => {
  const { t } = useTranslation();
  const label = isFullScreen
    ? t("workspace.surveys.edit.shrink_preview")
    : t("workspace.surveys.edit.expand_preview");
  return (
    <TooltipRenderer tooltipContent={label} triggerClass="flex">
      <Button
        variant="ghost"
        size="icon-sm"
        className="mr-1 size-[22px] rounded-md bg-white p-1 text-slate-500 hover:text-slate-700"
        aria-label={label}
        onClick={onToggle}>
        {isFullScreen ? <ShrinkIcon /> : <ExpandIcon />}
      </Button>
    </TooltipRenderer>
  );
};

/** The window bar's language menu, marking the language the previewed survey is on. */
export const LanguageSelector = ({
  languages,
  languageCode,
  setLanguageCode,
  locale,
}: {
  readonly languages: TSurveyLanguage[];
  readonly languageCode: string;
  readonly setLanguageCode: (code: string) => void;
  readonly locale?: TUserLocale;
}) => {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="mr-1 flex size-[22px] cursor-pointer items-center justify-center rounded-md bg-white p-1 text-slate-500 hover:text-slate-700"
          aria-label={t("workspace.surveys.edit.change_preview_language")}>
          <GlobeIcon className="h-full w-full" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {languages.map((surveyLang) => {
          const code = surveyLang.default ? "default" : surveyLang.language.code;
          return (
            <DropdownMenuItem
              key={surveyLang.language.code}
              className={cn("text-xs", languageCode === code && "font-semibold")}
              onSelect={() => setLanguageCode(code)}>
              {getLanguageLabel(surveyLang.language.code, locale ?? "en")}
              {surveyLang.default && ` (${t("common.default")})`}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
