"use client";

import { LockIcon } from "lucide-react";
import { type SyntheticEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useLabelledProperty } from "../hooks/use-value-labels";
import { getOpenChipParts } from "../lib/chip-label";
import { getOperatorName } from "../lib/operators";
import {
  draftFromRule,
  draftToOpenValues,
  getPopoverValueControl,
  isSameDraft,
  isSameValues,
} from "../lib/simple-rule";
import type { TOpenFilter } from "../lib/types";
import { FilterChip } from "./filter-chip";
import { RuleValueInput } from "./rule-value-input";

/**
 * An Open filter's chip (GLOSSARY: Open filter), whose body opens its values in a popover. The operator is
 * the editor's, so it is said, not offered. Done, or a click outside, saves the values, none of them being
 * All; Escape leaves them as they were. With `onMakeDefault` they can be made everyone's starting point.
 */
export const OpenFilterChip = ({
  openFilter: { property: listedProperty, filter, defaultValues },
  hint,
  onChange,
  onRemove,
  onMakeDefault,
  disabled,
}: Readonly<{
  openFilter: TOpenFilter;
  hint: string;
  onChange: (values: string[]) => void;
  onRemove?: () => void;
  onMakeDefault?: (values: string[]) => void;
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  const valueId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState(() => draftFromRule(listedProperty, filter));
  // What the popover opened with: a filter that changes underneath it is no edit of this person's.
  const [openedDraft, setOpenedDraft] = useState(draft);
  const [isInvalid, setIsInvalid] = useState(false);
  const property = useLabelledProperty(listedProperty, filter.values);
  const parts = getOpenChipParts(filter, property, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");
  const draftValues = draftToOpenValues(property, draft);
  const isUntouched = isSameDraft(draft, openedDraft);
  const isDefault = draftValues !== null && isSameValues(draftValues, defaultValues);
  const changeDraft = (next: Partial<typeof draft>) => {
    setDraft({ ...draft, ...next });
    setIsInvalid(false);
  };

  const handleOpenChange = (open: boolean) => {
    if (open) {
      const opened = draftFromRule(property, filter);
      setDraft(opened);
      setOpenedDraft(opened);
      setIsInvalid(false);
    } else if (draftValues && !isUntouched) {
      onChange(draftValues);
    }
    setIsOpen(open);
  };

  /** Close with the values, unless a typed one is malformed: then the popover stays and says so. */
  const finish = (apply: (values: string[]) => void) => {
    if (!draftValues) {
      setIsInvalid(true);
      return;
    }
    apply(draftValues);
    setIsOpen(false);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    finish((values) => {
      if (!isUntouched) onChange(values);
    });
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <FilterChip {...parts} pinnedHint={hint} disabled={disabled} onRemove={onRemove} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 p-3"
        aria-label={t("common.table_toolbar.edit_filter", { filter: property.label })}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setIsOpen(false);
        }}>
        <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
          <p className="truncate text-xs font-semibold text-slate-800">
            {property.label} {getOperatorName(filter.operator, t, property)}
          </p>
          <RuleValueInput
            id={valueId}
            property={property}
            operator={filter.operator}
            control={getPopoverValueControl(property, filter.operator)}
            value={draft.value}
            values={draft.values}
            invalid={isInvalid}
            onClear={() => changeDraft({ value: "" })}
            onChange={(value) => changeDraft({ value })}
            onValuesChange={(values) => changeDraft({ values })}
          />
          <div className="flex flex-wrap justify-end gap-2">
            {onMakeDefault && (
              <TooltipRenderer
                shouldRender={isDefault}
                focusableTrigger={isDefault}
                tooltipContent={t("common.table_toolbar.picks_are_default")}>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={isDefault}
                  onClick={() => finish(onMakeDefault)}>
                  {isDefault && <LockIcon />}
                  {t("common.table_toolbar.make_picks_default")}
                </Button>
              </TooltipRenderer>
            )}
            <Button type="submit" size="sm">
              {t("common.done")}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
};
