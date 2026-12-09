"use client";

import { AtSignIcon, XIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { elementIconMapping } from "@/modules/survey/components/element-form-input/components/recall-item-select";
import type { TOtherTextRecall } from "@/modules/survey/editor/lib/other-text-source";
import { getElementPickerLabel } from "@/modules/survey/editor/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Input } from "@/modules/ui/components/input";

interface OtherTextRecallProps {
  readonly localSurvey: TSurvey;
  readonly recall: TOtherTextRecall;
  readonly isMenuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
  /** Stores the picked source's id, or clears it with `undefined`. */
  readonly onChange: (sourceId: string | undefined) => void;
}

/**
 * Piped "Other" text (ENG-7427), set the way Recall is: `@` in the "Other" option opens this menu, and
 * the pick shows as a recall chip under the option. Without a pick, a one-line hint opens the same menu,
 * which is the only way in on a published survey, where the option's label is locked.
 */
export const OtherTextRecall = ({
  localSurvey,
  recall,
  isMenuOpen,
  onMenuOpenChange,
  onChange,
}: OtherTextRecallProps) => {
  const { t } = useTranslation();
  const source = recall.sources.find((element) => element.id === recall.sourceId);
  const containerRef = useRef<HTMLDivElement>(null);

  // The menu has no focusable trigger and unmounts on close, so hand focus back to this row's button
  // (the hint, or the chip's remove button once a question is picked) after it re-renders.
  const restoreFocus = () => {
    requestAnimationFrame(() => containerRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
  };

  return (
    <div className="pl-6" ref={containerRef}>
      {recall.sourceId === undefined ? (
        // A button as well as `@`: on a published survey the "Other" label is locked, so `@` can't be typed.
        <button
          type="button"
          className="flex items-center gap-1 rounded-sm text-xs text-slate-500 hover:text-slate-700"
          onClick={() => onMenuOpenChange(true)}>
          <AtSignIcon className="size-3" />
          {t("workspace.surveys.edit.other_text_recall_hint")}
        </button>
      ) : (
        <div className="flex items-center gap-1 text-xs text-slate-500">
          <span>{t("workspace.surveys.edit.other_text_recall_chip_prefix")}</span>
          <span
            className={
              recall.isUnavailable
                ? "inline-flex max-w-[60%] items-center gap-1 rounded-md bg-red-50 px-1.5 py-0.5 text-sm text-red-700"
                : "inline-flex max-w-[60%] items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-sm text-slate-700"
            }
            data-testid="other-text-recall-chip">
            <span className="truncate">
              {source
                ? `@${getElementPickerLabel(localSurvey, source, t)}`
                : t("workspace.surveys.edit.other_text_from_unavailable")}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-sm hover:bg-slate-200"
              aria-label={t("workspace.surveys.edit.other_text_recall_remove")}
              onClick={() => onChange(undefined)}>
              <XIcon className="size-3" />
            </button>
          </span>
        </div>
      )}
      {isMenuOpen && (
        <OtherTextRecallMenu
          localSurvey={localSurvey}
          sources={recall.sources}
          onOpenChange={onMenuOpenChange}
          onCloseAutoFocus={restoreFocus}
          onSelect={(sourceId) => {
            onChange(sourceId);
            onMenuOpenChange(false);
          }}
        />
      )}
    </div>
  );
};

interface OtherTextRecallMenuProps {
  readonly localSurvey: TSurvey;
  readonly sources: TSurveyElement[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onCloseAutoFocus: () => void;
  readonly onSelect: (sourceId: string) => void;
}

/** The Recall menu's look (search, icon rows), listing only the questions whose "Other" text can fill this one. */
const OtherTextRecallMenu = ({
  localSurvey,
  sources,
  onOpenChange,
  onCloseAutoFocus,
  onSelect,
}: OtherTextRecallMenuProps) => {
  const { t } = useTranslation();
  const [searchValue, setSearchValue] = useState("");

  const options = useMemo(() => {
    const query = searchValue.trim().toLowerCase();
    return sources
      .map((element) => ({ element, label: getElementPickerLabel(localSurvey, element, t) }))
      .filter(({ label }) => query === "" || label.toLowerCase().includes(query));
  }, [localSurvey, searchValue, sources, t]);

  return (
    <DropdownMenu defaultOpen={true} modal={true} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <div className="h-0 w-full" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="flex w-96 flex-col gap-2 bg-slate-50 p-3 text-xs text-slate-700"
        align="start"
        side="bottom"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseAutoFocus();
        }}>
        <p className="font-medium">{t("workspace.surveys.edit.other_text_recall_menu_title")}</p>
        <Input
          id="otherTextRecallSearchInput"
          placeholder={t("common.search")}
          className="w-full bg-white"
          onChange={(e) => setSearchValue(e.target.value)}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- same as the Recall menu: the search field takes focus when the menu opens
          autoFocus={true}
          value={searchValue}
          onKeyDown={(e) => {
            // Keep typed letters in the search field: the menu would otherwise jump to a matching item.
            e.stopPropagation();
            if (e.key === "ArrowDown") document.getElementById("otherTextRecallItem-0")?.focus();
          }}
        />
        <div className="max-h-72 overflow-x-hidden overflow-y-auto">
          {options.map(({ element, label }, index) => {
            const IconComponent = elementIconMapping[element.type as keyof typeof elementIconMapping];
            return (
              <DropdownMenuItem
                id={`otherTextRecallItem-${index}`}
                key={element.id}
                onSelect={() => onSelect(element.id)}
                className="flex w-full cursor-pointer items-center rounded-md p-2 focus:bg-slate-200 focus:outline-hidden">
                <div className="mr-2 size-4 shrink-0">
                  {IconComponent && <IconComponent className="size-4" />}
                </div>
                <p className="max-w-full overflow-hidden text-sm text-ellipsis whitespace-nowrap">{label}</p>
              </DropdownMenuItem>
            );
          })}
          {options.length === 0 && (
            <p className="p-2 text-sm font-medium text-slate-700">
              {t("workspace.surveys.edit.no_recall_items_found")}
            </p>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
