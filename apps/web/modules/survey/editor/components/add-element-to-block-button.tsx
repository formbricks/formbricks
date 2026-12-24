"use client";

import { createId } from "@paralleldrive/cuid2";
import { PlusIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useId, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { addElementToBlock } from "@/modules/survey/editor/lib/blocks";
import { scrollElementCardIntoView } from "@/modules/survey/editor/lib/utils";
import { getElementDefaults, universalElementPresets } from "@/modules/survey/lib/element-presets";
import { getGroupedElementTypes } from "@/modules/survey/lib/elements";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";

interface AddElementToBlockButtonProps {
  readonly localSurvey: TSurvey;
  readonly block: TSurveyBlock;
  readonly setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  readonly setActiveElementId: (elementId: string) => void;
  readonly workspace: TWorkspaceWithoutCustomCss;
  readonly isCxMode: boolean;
}

export const AddElementToBlockButton = ({
  localSurvey,
  block,
  setLocalSurvey,
  setActiveElementId,
  workspace,
  isCxMode,
}: AddElementToBlockButtonProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const groupedElementTypes = getGroupedElementTypes(t, isCxMode);

  const handleAddElement = (elementType: TSurveyElementTypeEnum) => {
    // Get language symbols and add multi-language support
    const languageSymbols = extractLanguageCodes(localSurvey.languages);

    const elementDefaults = getElementDefaults(elementType, workspace, t);
    // The defaults for `elementType` build an element of that type.
    const elementWithLabels = addMultiLanguageLabels(
      {
        ...universalElementPresets,
        ...elementDefaults,
        id: createId(),
        type: elementType,
      } as TSurveyElement,
      languageSymbols
    );

    // Validated against the rendered survey so the toast stays out of the updater; the write itself
    // re-applies to the latest state, so a snapshot this memoized card skipped can't undo other edits.
    const result = addElementToBlock(localSurvey, block.id, elementWithLabels);

    if (!result.ok) {
      toast.error(result.error.message);
      setOpen(false);
      return;
    }

    setLocalSurvey((prevSurvey) => {
      const latest = addElementToBlock(prevSurvey, block.id, elementWithLabels);
      return latest.ok ? latest.data : prevSurvey;
    });
    setOpen(false);
    setActiveElementId(elementWithLabels.id);
    scrollElementCardIntoView(elementWithLabels.id);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary">
          <PlusIcon className="size-4" />
          <div>
            <p className="text-sm font-medium text-slate-900">
              {t("workspace.surveys.edit.add_question_to_block")}
            </p>
          </div>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {groupedElementTypes.map((group, index) => (
          <DropdownMenuGroup key={group.category.id} aria-labelledby={`${menuId}-${group.category.id}`}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel
              id={`${menuId}-${group.category.id}`}
              className="pt-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
              {group.category.label}
            </DropdownMenuLabel>
            {group.elements.map((elementType) => (
              <DropdownMenuItem
                key={elementType.id}
                className="min-h-8"
                onClick={() => handleAddElement(elementType.id)}>
                <elementType.icon className="size-4" />
                <span className="ml-2">{elementType.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
