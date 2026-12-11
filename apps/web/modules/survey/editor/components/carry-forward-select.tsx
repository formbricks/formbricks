"use client";

import { createId } from "@paralleldrive/cuid2";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  getCarryForwardSource,
  getCarryForwardSources,
  getCarryForwardUpdate,
} from "@/modules/survey/editor/lib/carry-forward";
import { getElementPickerLabel } from "@/modules/survey/editor/lib/utils";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltip, TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { Label } from "@/modules/ui/components/label";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";

interface CarryForwardSelectProps {
  readonly localSurvey: TSurvey;
  readonly element: TSurveyElement;
  readonly elementIdx: number;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
}

/**
 * Carry forward (ENG-7427), one of the options' controls beside "Add option" and "Bulk edit": a
 * button-sized switch with the label and an (i). Turning it on opens the popover that picks the
 * earlier question to carry the picked options from; clicking the label opens the same popover. Shown
 * when an earlier question has options to carry, or when the question carries already.
 */
export const CarryForwardSelect = ({
  localSurvey,
  element,
  elementIdx,
  updateElement,
}: CarryForwardSelectProps) => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  // On, with no question picked yet: lives only while the popover is open. Nothing is carried until a
  // question is chosen, so closing the popover without one switches it off again.
  const [isPending, setIsPending] = useState(false);
  const sources = getCarryForwardSources(localSurvey, element.id);
  const current = getCarryForwardSource(localSurvey, element);
  if (sources.length === 0 && !current) return null;
  // A source left without options to carry still shows as the one chosen.
  const listed =
    current && !sources.some((source) => source.id === current.id) ? [...sources, current] : sources;

  const setSource = (sourceId: string | undefined) =>
    updateElement(elementIdx, getCarryForwardUpdate(localSurvey, element, sourceId, createId));

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (!open) setIsPending(false);
  };

  const handleCheckedChange = (checked: boolean) => {
    if (checked) {
      setIsPending(true);
      setIsOpen(true);
      return;
    }
    setIsPending(false);
    setIsOpen(false);
    if (current) setSource(undefined);
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverAnchor asChild>
        <div className="inline-flex h-8 items-center gap-2 rounded-md border border-primary/5 bg-secondary px-3 text-xs font-medium text-secondary-foreground">
          <Switch
            size="sm"
            checked={Boolean(current) || isPending}
            onCheckedChange={handleCheckedChange}
            aria-label={t("workspace.surveys.edit.carry_forward")}
          />
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              className="h-auto cursor-pointer px-0 py-0 text-xs text-inherit not-disabled:not-aria-disabled:hover:bg-transparent">
              {t("workspace.surveys.edit.carry_forward")}
            </Button>
          </PopoverTrigger>
          <InfoTooltip label={t("workspace.surveys.edit.carry_forward_help_label")}>
            {t("workspace.surveys.edit.carry_forward_help")}
          </InfoTooltip>
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" className="w-80">
        <Label htmlFor={`carry-forward-${element.id}`}>
          {t("workspace.surveys.edit.carry_forward_source")}
        </Label>
        <div className="mt-2">
          <Select
            value={current?.id ?? ""}
            onValueChange={(value: string) => {
              setSource(value);
              handleOpenChange(false);
            }}>
            <SelectTrigger id={`carry-forward-${element.id}`} className="w-full overflow-hidden">
              <SelectValue placeholder={t("workspace.surveys.edit.carry_forward_select_source")} />
            </SelectTrigger>
            <SelectContent className="max-w-md">
              {listed.map((source) => {
                const label = getElementPickerLabel(localSurvey, source, t);
                return (
                  <SelectItem key={source.id} value={source.id}>
                    <TruncationTooltip className="block truncate" content={label} side="right">
                      {label}
                    </TruncationTooltip>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </PopoverContent>
    </Popover>
  );
};
