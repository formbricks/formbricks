"use client";

import { type SyntheticEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { useLabelledProperty } from "../hooks/use-value-labels";
import { getOpenChipParts } from "../lib/chip-label";
import { getOperatorName } from "../lib/operators";
import { draftFromRule, draftToOpenValues, getPopoverValueControl, isSameValues } from "../lib/simple-rule";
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
  const [isInvalid, setIsInvalid] = useState(false);
  const property = useLabelledProperty(listedProperty, filter.values);
  const parts = getOpenChipParts(filter, property, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");
  const draftValues = draftToOpenValues(property, draft);
  const changeDraft = (next: Partial<typeof draft>) => {
    setDraft({ ...draft, ...next });
    setIsInvalid(false);
  };

  const handleOpenChange = (open: boolean) => {
    if (open) {
      setDraft(draftFromRule(property, filter));
      setIsInvalid(false);
    } else if (draftValues && !isSameValues(draftValues, filter.values)) {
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
      if (!isSameValues(values, filter.values)) onChange(values);
    });
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <FilterChip {...parts} pinnedHint={hint} disabled={disabled} onRemove={onRemove} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 p-3"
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
            onChange={(value) => changeDraft({ value })}
            onValuesChange={(values) => changeDraft({ values })}
          />
          <div className="flex justify-end gap-2">
            {onMakeDefault && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={draftValues !== null && isSameValues(draftValues, defaultValues)}
                onClick={() => finish(onMakeDefault)}>
                {t("common.table_toolbar.make_picks_default")}
              </Button>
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
