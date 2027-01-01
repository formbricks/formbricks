"use client";

import { type SyntheticEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { useLabelledProperty } from "../hooks/use-value-labels";
import { getChipLabel, getChipParts } from "../lib/chip-label";
import { NO_VALUE_OPERATORS, getOperatorName } from "../lib/operators";
import {
  type TRuleDraft,
  draftFromRule,
  draftToRule,
  getPopoverValueControl,
  isSameValues,
  switchDraftOperator,
} from "../lib/simple-rule";
import type {
  TFilterProperty,
  TFilterScope,
  TOwnFilterScope,
  TRuleOperator,
  TTableFilter,
} from "../lib/types";
import { FilterChip } from "./filter-chip";
import { FilterScopeSelect } from "./filter-scope-select";
import { RuleValueInput } from "./rule-value-input";

const isSameRule = (a: TTableFilter, b: TTableFilter | undefined) =>
  a.property === b?.property && a.operator === b.operator && isSameValues(a.values, b.values);

/** The chip a draft shows while its popover is open: the property and operator, with what is picked so far. */
const draftAsFilter = (property: TFilterProperty, draft: TRuleDraft): TTableFilter => ({
  property: property.id,
  operator: draft.operator || (property.ruleOperators?.[0] ?? "equals"),
  values: draft.values.length > 0 ? draft.values : [draft.value].filter(Boolean),
});

/** One rule's operator and value, in its chip's popover. */
const RuleEditor = ({
  property,
  draft,
  onDraftChange,
  invalid,
  onSubmit,
  scope,
  onScopeChange,
  onOpenAdvancedFilter,
}: Readonly<{
  property: TFilterProperty;
  draft: TRuleDraft;
  onDraftChange: (draft: TRuleDraft) => void;
  invalid: boolean;
  onSubmit: () => void;
  scope: TFilterScope;
  /** Absent: this person cannot share the filter, so who sees it is not asked. */
  onScopeChange?: (scope: TFilterScope) => void;
  onOpenAdvancedFilter?: () => void;
}>) => {
  const { t } = useTranslation();
  const valueId = useId();
  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
      <p className="truncate text-xs font-semibold text-slate-800">{getChipLabel(property)}</p>
      <Select
        value={draft.operator}
        onValueChange={(operator) =>
          onDraftChange(switchDraftOperator(property, draft, operator as TRuleOperator))
        }>
        <SelectTrigger className="bg-white" aria-label={t("common.table_toolbar.select_operator")}>
          <SelectValue placeholder={t("common.table_toolbar.select_operator")} />
        </SelectTrigger>
        <SelectContent>
          {(property.ruleOperators ?? []).map((operator) => (
            <SelectItem key={operator} value={operator}>
              {getOperatorName(operator, t, property)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <RuleValueInput
        id={valueId}
        property={property}
        operator={draft.operator}
        control={getPopoverValueControl(property, draft.operator)}
        value={draft.value}
        values={draft.values}
        invalid={invalid}
        onChange={(value) => onDraftChange({ ...draft, value })}
        onValuesChange={(values) => onDraftChange({ ...draft, values })}
      />
      {onScopeChange && (
        <FilterScopeSelect
          value={scope}
          canPin={!draft.operator || !NO_VALUE_OPERATORS.includes(draft.operator)}
          onChange={onScopeChange}
        />
      )}
      <div className="flex justify-end gap-2">
        {onOpenAdvancedFilter && (
          <Button type="button" size="sm" variant="secondary" onClick={onOpenAdvancedFilter}>
            {t("common.table_toolbar.advance_filter")}
          </Button>
        )}
        <Button type="submit" size="sm">
          {t("common.done")}
        </Button>
      </div>
    </form>
  );
};

/**
 * A rule's chip whose body opens one rule's operator and value in a popover (TableToolbar
 * `filter.simpleRules`), rather than the whole Advanced filter. Without `rule` it is a new rule's draft:
 * the chip shows what is picked so far and `onClose` drops it. Done, or a click outside, saves a finished
 * rule; an unfinished one is never saved, and Escape leaves the rule as it was. With
 * `onOpenAdvancedFilter`, an Advanced filter button next to Done hands the finished rule (or null when
 * there is nothing new to save) over and closes the popover; the caller saves it and opens the dialog.
 * With `scope`, "Who sees it" shares the rule once it is finished: saved as the person's own first, so
 * a share they then call off leaves it theirs.
 */
export const RuleFilterChip = ({
  property: listedProperty,
  rule,
  defaultOpen = false,
  onCommit,
  onRemove,
  onClose,
  onOpenAdvancedFilter,
  scope: ownScope,
  disabled,
}: Readonly<{
  property: TFilterProperty;
  rule?: TTableFilter;
  defaultOpen?: boolean;
  onCommit: (rule: TTableFilter) => void;
  onRemove: () => void;
  onClose?: () => void;
  onOpenAdvancedFilter?: (rule: TTableFilter | null) => void;
  scope?: TOwnFilterScope;
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState(() => draftFromRule(listedProperty, rule));
  const [draftScope, setDraftScope] = useState<TFilterScope>("own");
  const [invalid, setInvalid] = useState(false);
  const shownFilter = rule ?? draftAsFilter(listedProperty, draft);
  // Picked values named by their labels, looked up for a property whose values are ids.
  const property = useLabelledProperty(listedProperty, shownFilter.values);
  const parts = getChipParts(shownFilter, property, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");

  const close = () => {
    setIsOpen(false);
    onClose?.();
  };

  const save = (keepOpenIfUnfinished: boolean) => {
    const next = draftToRule(property, draft);
    if (!next && keepOpenIfUnfinished) {
      setInvalid(true);
      return;
    }
    if (next && !isSameRule(next, rule)) onCommit(next);
    if (next && draftScope !== "own") ownScope?.onChangeScope(next, draftScope);
    close();
  };

  const openAdvancedFilter = () => {
    const next = draftToRule(property, draft);
    close();
    onOpenAdvancedFilter?.(next && !isSameRule(next, rule) ? next : null);
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      save(false);
      return;
    }
    setDraft(draftFromRule(property, rule));
    setDraftScope("own");
    setInvalid(false);
    setIsOpen(true);
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <FilterChip {...parts} disabled={disabled} onRemove={rule ? onRemove : close} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 p-3"
        aria-label={t("common.table_toolbar.edit_filter", { filter: getChipLabel(property) })}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          close();
        }}>
        <RuleEditor
          property={property}
          draft={draft}
          onDraftChange={(next) => {
            setDraft(next);
            setInvalid(false);
            // "Is set" has no value to pick, so a filter switched to it can no longer be pinned.
            if (draftScope === "open" && next.operator && NO_VALUE_OPERATORS.includes(next.operator)) {
              setDraftScope("own");
            }
          }}
          scope={draftScope}
          onScopeChange={ownScope ? setDraftScope : undefined}
          invalid={invalid}
          onSubmit={() => save(true)}
          onOpenAdvancedFilter={onOpenAdvancedFilter ? openAdvancedFilter : undefined}
        />
      </PopoverContent>
    </Popover>
  );
};
