"use client";

import { PlusIcon } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useLabelledProperty } from "../hooks/use-value-labels";
import { getChipParts, getOpenChipParts } from "../lib/chip-label";
import {
  getLockedQuickValues,
  isQuickFilter,
  removeFilterAt,
  replaceFilterAt,
  setDateQuickFilter,
  toggleQuickFilterValue,
} from "../lib/filter-state";
import { isSameValues, lockedFilterAsShown, quickFilterAsRule, ruleAsQuickFilter } from "../lib/simple-rule";
import type {
  TFilterProperty,
  TLockedFilters,
  TOpenFilters,
  TOwnFilterScope,
  TRuleOperator,
  TTableFilter,
} from "../lib/types";
import { DateFilterEditor } from "./date-filter-editor";
import { FilterChip } from "./filter-chip";
import { FilterValueList } from "./filter-value-list";
import { RuleFilterChip } from "./rule-filter-chip";
import { SharedFilterChip } from "./shared-filter-chip";

/** One quick filter's chip, whose body reopens that filter's values in place. */
const QuickFilterChip = ({
  filter,
  property: listedProperty,
  filters,
  index,
  onFiltersChange,
  locked,
  disabled,
}: Readonly<{
  filter: TTableFilter;
  property: TFilterProperty;
  filters: readonly TTableFilter[];
  index: number;
  onFiltersChange: (filters: TTableFilter[]) => void;
  locked?: TLockedFilters;
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const property = useLabelledProperty(listedProperty, filter.values);
  const parts = getChipParts(filter, property, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <FilterChip
          {...parts}
          disabled={disabled}
          onRemove={() => onFiltersChange(removeFilterAt(filters, index))}
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-1">
        {property.valueType === "date" ? (
          <DateFilterEditor
            property={property}
            filter={filter}
            onChange={(next) => {
              onFiltersChange(setDateQuickFilter(filters, property.id, next));
              setIsOpen(false);
            }}
          />
        ) : (
          <FilterValueList
            property={property}
            selected={filter.values}
            locked={getLockedQuickValues(locked?.filters ?? [], property.id)}
            lockedHint={locked?.valueHint ?? locked?.hint}
            onToggle={(value) => onFiltersChange(toggleQuickFilterValue(filters, property.id, value))}
          />
        )}
      </PopoverContent>
    </Popover>
  );
};

/** One rule's chip: reopens that rule alone in a popover with `simpleRules`, else Advanced filter. */
const RuleChip = ({
  filter,
  property,
  filters,
  index,
  onFiltersChange,
  onEditRules,
  simpleRules,
  toStored = (rule) => rule,
  scope,
  disabled,
}: Readonly<{
  filter: TTableFilter;
  property: TFilterProperty;
  filters: readonly TTableFilter[];
  index: number;
  onFiltersChange: (filters: TTableFilter[]) => void;
  /** Opens Advanced filter, starting from `filters` when a chip has just saved its rule. */
  onEditRules?: (filters?: TTableFilter[]) => void;
  simpleRules?: boolean;
  /** How a saved rule is stored: as it is, or back as the quick filter it was opened from. */
  toStored?: (rule: TTableFilter) => TTableFilter;
  scope?: TOwnFilterScope;
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  // The simple-rule chip looks its labels up itself; this one only for its own chip.
  const labelled = useLabelledProperty(property, simpleRules ? [] : filter.values);
  const onRemove = () => onFiltersChange(removeFilterAt(filters, index));
  if (simpleRules) {
    return (
      <RuleFilterChip
        property={property}
        rule={filter}
        scope={scope && { onChangeScope: (rule, to) => scope.onChangeScope(toStored(rule), to) }}
        disabled={disabled}
        onCommit={(rule) => onFiltersChange(replaceFilterAt(filters, index, toStored(rule)))}
        onRemove={onRemove}
        onOpenAdvancedFilter={
          onEditRules &&
          ((rule) => {
            if (!rule) return onEditRules();
            const next = replaceFilterAt(filters, index, toStored(rule));
            onFiltersChange(next);
            onEditRules(next);
          })
        }
      />
    );
  }
  const parts = getChipParts(filter, labelled, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");
  return (
    <FilterChip
      {...parts}
      disabled={disabled}
      onClick={onEditRules && (() => onEditRules())}
      onRemove={onRemove}
    />
  );
};

/** A locked filter's chip: opened and taken off by whoever may change it for everyone, else read only. */
const LockedChip = ({
  filter,
  property: listedProperty,
  hint,
  onRemove,
  onChange,
  onChangeScope,
  disabled,
}: Readonly<{
  filter: TTableFilter;
  property: TFilterProperty;
  hint: string;
  onRemove?: () => void;
  onChange?: (values: string[]) => void;
  onChangeScope?: ComponentProps<typeof SharedFilterChip>["onChangeScope"];
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  const property = useLabelledProperty(listedProperty, filter.values);
  const getParts = (named: TFilterProperty) =>
    getChipParts(filter, named, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US");
  if (onChange && !isQuickFilter(filter)) {
    const operator = filter.operator as TRuleOperator;
    return (
      <SharedFilterChip
        scope="locked"
        // Held to the operator it was locked with, as a pinned filter is.
        property={{ ...listedProperty, ruleOperators: [operator] }}
        filter={{ ...filter, operator }}
        getParts={getParts}
        hint={hint}
        onChange={onChange}
        onRemove={onRemove}
        onChangeScope={onChangeScope}
        disabled={disabled}
      />
    );
  }
  return <FilterChip {...getParts(property)} lockedHint={hint} disabled={disabled} onRemove={onRemove} />;
};

/** A pinned filter's chip, whose body opens the values this person picks. */
const OpenChip = ({
  openFilter: { id, property, filter, defaultValues },
  openFilters: { hint, onChange, onRemove, onMakeDefault, onChangeScope },
  disabled,
}: Readonly<{
  openFilter: TOpenFilters["filters"][number];
  openFilters: TOpenFilters;
  disabled?: boolean;
}>) => {
  const { t, i18n } = useTranslation();
  return (
    <SharedFilterChip
      scope="open"
      property={property}
      filter={filter}
      getParts={(named) =>
        getOpenChipParts(filter, named, t, i18n.resolvedLanguage ?? i18n.language ?? "en-US")
      }
      defaultValues={defaultValues}
      hint={hint}
      onChange={(values) => onChange(id, values)}
      onRemove={onRemove && (() => onRemove(id))}
      onMakeDefault={onMakeDefault && ((values) => onMakeDefault(id, values))}
      onChangeScope={onChangeScope && ((values, to) => onChangeScope(id, values, to))}
      disabled={disabled}
    />
  );
};

/**
 * The bar under the toolbar, shown while at least one filter is active: one chip per filter, `+` to
 * add another, and Clear all. Chips wrap; the page never scrolls sideways. `draftProperty` is a rule
 * just started from the Filter menu (`simpleRules`): its chip opens at once, and is saved only once
 * finished.
 */
export const FilterChipRow = ({
  properties,
  filters,
  onFiltersChange,
  onAddFilter,
  onEditRules,
  simpleRules,
  draftProperty,
  onDraftClose,
  onClearAll,
  clearAllLabel,
  clearAllHint,
  scope,
  locked,
  openFilters,
  disabled,
}: Readonly<{
  properties: readonly TFilterProperty[];
  filters: readonly TTableFilter[];
  onFiltersChange: (filters: TTableFilter[]) => void;
  onAddFilter: () => void;
  /** Opens Advanced filter, starting from `filters` when a chip has just saved its rule. */
  onEditRules?: (filters?: TTableFilter[]) => void;
  simpleRules?: boolean;
  draftProperty?: TFilterProperty;
  onDraftClose?: () => void;
  onClearAll: () => void;
  /** Names the button where it leaves the shared filters on, with what it does on hover. Absent: Clear all. */
  clearAllLabel?: string;
  clearAllHint?: string;
  /** Whoever may share their own filters with everyone. */
  scope?: TOwnFilterScope;
  locked?: TLockedFilters;
  openFilters?: TOpenFilters;
  disabled?: boolean;
}>) => {
  const { t } = useTranslation();
  const propertyById = new Map(properties.map((property) => [property.id, property]));

  const lockedFilters = locked?.filters ?? [];
  const lockedForYou = locked?.forYou ?? [];
  const pinned = openFilters?.filters ?? [];
  const sharedCount = lockedFilters.length + lockedForYou.length + pinned.length;
  const hasOwn = filters.length > 0 || Boolean(draftProperty);
  // Something to clear: a filter of their own, or an Open one that is not at its defaults.
  const canClear =
    filters.length > 0 ||
    pinned.some(({ filter, defaultValues }) => !isSameValues(filter.values, defaultValues));
  if (sharedCount === 0 && !hasOwn) {
    return null;
  }

  return (
    <div
      className="flex items-start justify-between gap-2 rounded-lg bg-slate-100 px-2 py-1.5"
      data-testid="table-filter-chips">
      <ul
        className="flex min-w-0 flex-wrap items-center gap-1.5"
        aria-label={t("common.table_toolbar.active_filters")}>
        {lockedForYou.map((filter, index) => (
          <li key={`for-you-${filter.label}-${index}`} className="max-w-full">
            <FilterChip
              label={filter.label}
              value={filter.value}
              accessibleName={`${filter.label} ${filter.value}`}
              lockedHint={filter.hint}
              lockedFor="you"
              disabled={disabled}
            />
          </li>
        ))}
        {lockedFilters.map((filter, index) => {
          // A locked filter can be on a property this person cannot filter by themselves: named by its own
          // label then, and read as text.
          const property = propertyById.get(filter.property) ?? {
            id: filter.property,
            label: locked?.labels?.[index] ?? filter.property,
            valueType: "string" as const,
          };
          const { onRemove, onChange, onChangeScope } = locked ?? {};
          return (
            <li key={`locked-${filter.property}-${filter.operator}-${index}`} className="max-w-full">
              <LockedChip
                filter={lockedFilterAsShown(property, filter, simpleRules)}
                property={property}
                hint={locked?.hint ?? ""}
                disabled={disabled}
                onRemove={onRemove && (() => onRemove(index))}
                onChange={onChange && ((values) => onChange(index, values))}
                onChangeScope={onChangeScope && ((values, to) => onChangeScope(index, values, to))}
              />
            </li>
          );
        })}
        {openFilters?.filters.map((openFilter) => (
          <li key={`open-${openFilter.id}`} className="max-w-full">
            <OpenChip openFilter={openFilter} openFilters={openFilters} disabled={disabled} />
          </li>
        ))}
        {sharedCount > 0 && hasOwn && <li aria-hidden="true" className="mx-0.5 h-5 w-px bg-slate-300" />}
        {filters.map((filter, index) => {
          const property = propertyById.get(filter.property);
          if (!property) return null;
          // Keyed without the operator, so a chip whose operator is changed in its popover stays mounted
          // and keeps the focus.
          const key = `${filter.property}-${index}`;
          // With simple rules, a quick filter that means "is" any of its values opens as that rule, so
          // its popover offers the property's other operators too; saved as "is", it is ticked values again.
          const asRule = simpleRules ? quickFilterAsRule(property, filter) : null;
          if (asRule) {
            return (
              <li key={key} className="max-w-full">
                <RuleChip
                  filter={asRule}
                  property={property}
                  filters={filters}
                  index={index}
                  onFiltersChange={onFiltersChange}
                  onEditRules={onEditRules}
                  simpleRules
                  toStored={(rule) => ruleAsQuickFilter(property, rule)}
                  scope={scope}
                  disabled={disabled}
                />
              </li>
            );
          }
          if (isQuickFilter(filter)) {
            return (
              <li key={key} className="max-w-full">
                <QuickFilterChip
                  filter={filter}
                  property={property}
                  filters={filters}
                  index={index}
                  onFiltersChange={onFiltersChange}
                  locked={locked}
                  disabled={disabled}
                />
              </li>
            );
          }
          return (
            <li key={key} className="max-w-full">
              <RuleChip
                filter={filter}
                property={property}
                filters={filters}
                index={index}
                onFiltersChange={onFiltersChange}
                onEditRules={onEditRules}
                simpleRules={simpleRules}
                scope={scope}
                disabled={disabled}
              />
            </li>
          );
        })}
        {draftProperty && (
          <li key={`draft-${draftProperty.id}`} className="max-w-full">
            <RuleFilterChip
              property={draftProperty}
              defaultOpen
              disabled={disabled}
              onCommit={(rule) => onFiltersChange([...filters, rule])}
              onRemove={() => onDraftClose?.()}
              onClose={onDraftClose}
              scope={scope}
              onOpenAdvancedFilter={
                onEditRules &&
                ((rule) => {
                  if (!rule) return onEditRules();
                  const next = [...filters, rule];
                  onFiltersChange(next);
                  onEditRules(next);
                })
              }
            />
          </li>
        )}
        <li>
          <button
            type="button"
            onClick={onAddFilter}
            disabled={disabled}
            data-filter-add=""
            aria-label={t("common.table_toolbar.add_filter")}
            className="flex size-7 items-center justify-center rounded-md text-slate-600 hover:bg-white hover:text-slate-900 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden">
            <PlusIcon className="size-4" />
          </button>
        </li>
      </ul>
      {canClear && (
        <TooltipRenderer tooltipContent={clearAllHint} shouldRender={Boolean(clearAllHint)}>
          <button
            type="button"
            onClick={onClearAll}
            disabled={disabled}
            className="h-7 shrink-0 rounded-md px-2 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-white focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden">
            {clearAllLabel ?? t("common.clear_all")}
          </button>
        </TooltipRenderer>
      )}
    </div>
  );
};
