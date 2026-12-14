"use client";

import { createId } from "@paralleldrive/cuid2";
import * as Collapsible from "@radix-ui/react-collapsible";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { cn } from "@/lib/cn";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { getElementDefaults, universalElementPresets } from "@/modules/survey/lib/element-presets";
import {
  type TElement,
  type TElementCategoryMeta,
  getCXElementTypes,
  getElementCategories,
  getElementTypes,
} from "@/modules/survey/lib/elements";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface AddElementButtonProps {
  readonly addElement: (element: TSurveyElement) => void;
  readonly workspace: TWorkspaceWithoutCustomCss;
  readonly isCxMode: boolean;
}

export const AddElementButton = ({ addElement, workspace, isCxMode }: AddElementButtonProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const availableElementTypes = isCxMode ? getCXElementTypes(t) : getElementTypes(t);
  const categories = getElementCategories(t);

  const handleAddElement = (elementType: TElement) => {
    // The defaults for `elementType.id` build an element of that type.
    addElement({
      ...universalElementPresets,
      ...getElementDefaults(elementType.id, workspace, t),
      id: createId(),
      type: elementType.id,
    } as TSurveyElement);
    setOpen(false);
  };

  // Group the available element types by category while keeping their defined order.
  const elementsByCategory = new Map<string, TElement[]>();
  for (const elementType of availableElementTypes) {
    const group = elementsByCategory.get(elementType.category) ?? [];
    group.push(elementType);
    elementsByCategory.set(elementType.category, group);
  }

  // Only render categories that actually contain elements (CX mode uses a subset).
  const visibleCategories = categories.filter(
    (category) => (elementsByCategory.get(category.id)?.length ?? 0) > 0
  );

  const renderCategory = (category: TElementCategoryMeta) => {
    const elements = elementsByCategory.get(category.id) ?? [];
    return (
      <div key={category.id} className="mb-1">
        <p
          className={cn(
            "px-2 pt-3 pb-1 text-xs font-semibold tracking-wide uppercase",
            category.labelClassName
          )}>
          {category.label}
        </p>
        {elements.map((elementType) => (
          <TooltipRenderer key={elementType.id} tooltipContent={elementType.description} triggerClass="block">
            <Button
              type="button"
              variant="ghost"
              className="group flex h-auto w-full items-center justify-start gap-2.5 rounded-md px-2 py-1.5 text-left text-sm font-medium whitespace-normal text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              onClick={() => handleAddElement(elementType)}>
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-md",
                  category.iconClassName
                )}>
                <elementType.icon className="size-4" aria-hidden="true" />
              </span>
              <span>{elementType.label}</span>
            </Button>
          </TooltipRenderer>
        ))}
      </div>
    );
  };

  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className={cn(
        open ? "shadow-lg" : "shadow-md",
        "group w-full overflow-hidden rounded-lg border border-slate-300 bg-white duration-200 hover:cursor-pointer hover:bg-slate-50"
      )}>
      {/* Not `asChild` with a `div`: Radix forwards the click handler and aria state to the child but
          adds no role and no tabIndex, so the control was unreachable by keyboard — a user could not
          open the element picker at all. Letting Radix render its own `<Button>` fixes that and
          gives tests a real button role; the data-testid keeps them off the rendered copy, which
          also appears in the live preview. */}
      <Collapsible.CollapsibleTrigger
        className="group h-full w-full text-left"
        data-testid="add-element-trigger">
        <div className="flex">
          <div className="flex w-10 items-center justify-center rounded-l-[7px] bg-brand-dark group-aria-expanded:rounded-br group-aria-expanded:rounded-bl-none">
            <PlusIcon className="size-5 text-white" />
          </div>
          <div className="px-4 py-3">
            <p className="text-sm font-semibold">{t("workspace.surveys.edit.add_block")}</p>
            <p className="mt-1 text-xs text-slate-500">
              {t("workspace.surveys.edit.choose_the_first_question_on_your_block")}
            </p>
          </div>
        </div>
      </Collapsible.CollapsibleTrigger>
      <Collapsible.CollapsibleContent
        data-testid="add-element-picker"
        className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <div className="grid grid-cols-1 gap-x-6 px-3 pb-3 sm:grid-cols-2">
          <div>{visibleCategories.filter((category) => category.column === 1).map(renderCategory)}</div>
          <div>{visibleCategories.filter((category) => category.column === 2).map(renderCategory)}</div>
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};
