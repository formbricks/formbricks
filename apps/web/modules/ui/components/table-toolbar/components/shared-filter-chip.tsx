"use client";

import { LockIcon } from "lucide-react";
import { type SyntheticEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useLabelledProperty } from "../hooks/use-value-labels";
import { type TChipParts, getChipLabel } from "../lib/chip-label";
import { NO_VALUE_OPERATORS, getOperatorName } from "../lib/operators";
import {
  draftFromRule,
  draftToOpenValues,
  getPopoverValueControl,
  isSameDraft,
  isSameValues,
} from "../lib/simple-rule";
import type { TFilterProperty, TFilterScope, TRuleOperator, TTableFilter } from "../lib/types";
import { FilterChip } from "./filter-chip";
import { FILTER_SCOPE_ICON, FilterScopeSelect } from "./filter-scope-select";
import { RuleValueInput } from "./rule-value-input";

/**
 * The chip of a filter everyone gets (GLOSSARY: Open filter, Locked filter), whose body opens its values in
 * a popover. The operator was set with the filter, so it is said, not offered. Done, or a click outside,
 * hands the values over; Escape leaves them as they were. An Open filter may hold none, meaning All.
 * `onChangeScope` is for whoever may share filters: it adds "Who sees it".
 */
export const SharedFilterChip = ({
  scope,
  property: listedProperty,
  filter,
  getParts,
  defaultValues,
  hint,
  onChange,
  onRemove,
  onMakeDefault,
  onChangeScope,
  disabled,
}: Readonly<{
  scope: Exclude<TFilterScope, "own">;
  property: TFilterProperty;
  filter: TTableFilter & { operator: TRuleOperator };
  getParts: (property: TFilterProperty) => TChipParts;
  /** An Open filter's defaults: values that differ are marked, and can be put back. */
  defaultValues?: readonly string[];
  hint: string;
  onChange: (values: string[]) => void;
  onRemove?: () => void;
  onMakeDefault?: (values: string[]) => void;
  onChangeScope?: (values: string[], scope: TFilterScope) => void;
  disabled?: boolean;
}>) => {
  const { t } = useTranslation();
  const valueId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState(() => draftFromRule(listedProperty, filter));
  // What the popover opened with: a filter that changes underneath it is no edit of this person's.
  const [openedDraft, setOpenedDraft] = useState(draft);
  const [draftScope, setDraftScope] = useState<TFilterScope>(scope);
  const [isInvalid, setIsInvalid] = useState(false);
  const property = useLabelledProperty(listedProperty, filter.values);
  const takesValue = !NO_VALUE_OPERATORS.includes(filter.operator);
  // Only an Open filter may hold no value: "All" is nothing to lock, nor a filter of one's own.
  const enteredValues = draftToOpenValues(property, draft);
  const isUnfinished = takesValue && draftScope !== "open" && enteredValues?.length === 0;
  const draftValues = isUnfinished ? null : enteredValues;
  const isUntouched = isSameDraft(draft, openedDraft);
  const isDefault =
    defaultValues !== undefined && draftValues !== null && isSameValues(draftValues, defaultValues);
  const TitleIcon = FILTER_SCOPE_ICON[draftScope];
  const changeDraft = (next: Partial<typeof draft>) => {
    setDraft({ ...draft, ...next });
    setIsInvalid(false);
  };

  const save = (values: string[]) => {
    // Untouched, the values move as they were saved: a field that is gone from the dashboard is read as text,
    // which shows only the first of several.
    if (draftScope !== scope) onChangeScope?.(isUntouched ? [...filter.values] : values, draftScope);
    else if (!isUntouched) onChange(values);
  };

  const handleOpenChange = (open: boolean) => {
    if (open) {
      const opened = draftFromRule(property, filter);
      setDraft(opened);
      setOpenedDraft(opened);
      setDraftScope(scope);
      setIsInvalid(false);
    } else if (draftValues) {
      save(draftValues);
    }
    setIsOpen(open);
  };

  /** Close with the values, unless one is missing or malformed: then the popover stays and says so. */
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
    finish(save);
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <FilterChip
          {...getParts(property)}
          {...(scope === "locked" ? { lockedHint: hint, opens: true } : { pinnedHint: hint })}
          isChanged={defaultValues !== undefined && !isSameValues(filter.values, defaultValues)}
          disabled={disabled}
          onRemove={onRemove}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 p-3"
        aria-label={t("common.table_toolbar.edit_filter", { filter: getChipLabel(property) })}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setIsOpen(false);
        }}>
        <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
          <p className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-800">
            {TitleIcon && <TitleIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />}
            <span className="truncate">
              {getChipLabel(property)} {getOperatorName(filter.operator, t, property)}
            </span>
          </p>
          <RuleValueInput
            id={valueId}
            property={property}
            operator={filter.operator}
            control={getPopoverValueControl(property, filter.operator)}
            value={draft.value}
            values={draft.values}
            invalid={isInvalid}
            onClear={draftScope === "open" ? () => changeDraft({ value: "" }) : undefined}
            onChange={(value) => changeDraft({ value })}
            onValuesChange={(values) => changeDraft({ values })}
          />
          {onChangeScope && (
            <FilterScopeSelect
              value={draftScope}
              canPin={takesValue}
              onChange={(next) => {
                setDraftScope(next);
                setIsInvalid(false);
              }}
            />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {defaultValues && draftScope === "open" && !isDefault && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="mr-auto"
                onClick={() => {
                  onChange([...defaultValues]);
                  setIsOpen(false);
                }}>
                {t("common.table_toolbar.reset_to_default")}
              </Button>
            )}
            {onMakeDefault && draftScope === "open" && (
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
                  {t("common.table_toolbar.set_as_default")}
                </Button>
              </TooltipRenderer>
            )}
            <Button type="submit" size="sm">
              {t("common.done")}
            </Button>
          </div>
          {onMakeDefault && draftScope === "open" && (
            <p className="text-xs text-slate-500">{t("common.table_toolbar.set_as_default_note")}</p>
          )}
        </form>
      </PopoverContent>
    </Popover>
  );
};
