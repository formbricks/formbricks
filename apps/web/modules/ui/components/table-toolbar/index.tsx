"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { useTypedValueReplay } from "@/modules/ui/lib/replay-typed-value";
import { AdvancedFilterDialog } from "./components/advanced-filter-dialog";
import { FilterChipRow } from "./components/filter-chip-row";
import { FilterMenu } from "./components/filter-menu";
import { type TTableSettingsProps, TableSettingsPopover } from "./components/table-settings-popover";
import { isSameSearch } from "./lib/search-sync";
import type {
  TFilterProperty,
  TLockedFilters,
  TOpenFilters,
  TOwnFilterScope,
  TTableFilter,
} from "./lib/types";

export type { TTableColumnSetting, TTableToggleSetting } from "./components/table-settings-popover";
export { ListTable, type TListTableColumnMeta } from "./components/list-table";
export { TableNoMatch } from "./components/table-no-match";
export type {
  TFilterOption,
  TFilterProperty,
  TLockedFilters,
  TOpenFilters,
  TSortOption,
  TTableFilter,
} from "./lib/types";

const SEARCH_DEBOUNCE_MS = 300;

/** Search that keeps its own text while typing and reports it once the user pauses. */
const ToolbarSearch = ({
  value,
  onChange,
  placeholder,
}: Readonly<{ value: string; onChange: (value: string) => void; placeholder?: string }>) => {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  const searchRef = useTypedValueReplay<HTMLInputElement>(undefined, text);
  const [lastValue, setLastValue] = useState(value);

  // An outside change (Clear all, back navigation) replaces what is in the box. Adjusted while
  // rendering rather than in an effect, so the box never shows the stale text for a frame. Our own
  // write comes back trimmed, so it only counts as outside when it differs after trimming both.
  if (value !== lastValue) {
    setLastValue(value);
    if (!isSameSearch(text, value)) setText(value);
  }

  useEffect(() => {
    if (isSameSearch(text, value)) return undefined;
    const timeout = setTimeout(() => onChange(text), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of the typed text schedules a write
  }, [text]);

  return (
    <div className="flex h-8 w-44 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 focus-within:ring-1 focus-within:ring-slate-400 sm:w-56">
      <SearchIcon className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
      <input
        ref={searchRef}
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={placeholder ?? t("common.search")}
        aria-label={placeholder ?? t("common.search")}
        className="h-full w-full min-w-0 border-none bg-transparent p-0 text-sm text-slate-800 placeholder:text-slate-400 focus:ring-0 focus:outline-hidden [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button
          type="button"
          onClick={() => {
            setText("");
            onChange("");
          }}
          aria-label={t("common.table_toolbar.clear_search")}
          className="text-slate-400 hover:text-slate-700">
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
};

export type TTableToolbarProps = {
  settings?: TTableSettingsProps;
  search?: { value: string; onChange: (value: string) => void; placeholder?: string };
  filter?: {
    properties: readonly TFilterProperty[];
    filters: readonly TTableFilter[];
    onFiltersChange: (filters: TTableFilter[]) => void;
    /** Called when the Filter menu or the Advanced filter first opens, for tables that load options late. */
    onOpen?: () => void;
    /** Filters set for everyone, shown locked before the person's own. */
    locked?: TLockedFilters;
    /** Filters pinned for everyone whose values each person picks, shown between the two. */
    openFilters?: TOpenFilters;
    /** Clear all, where it does more than drop the person's own filters: put Open filters back too. */
    onClearAll?: () => void;
    /** What Clear all is called, and explained as on hover, where shared filters stay on. */
    clearAllLabel?: string;
    clearAllHint?: string;
    /** For whoever may share their own filters with everyone: adds "Who sees it" to a rule's popover. */
    scope?: TOwnFilterScope;
    /**
     * Simple-first filtering: the Filter menu lists and searches every property, and a rule is added
     * and edited one at a time in a popover on its chip. Advanced filter stays for several rules at once.
     */
    simpleRules?: boolean;
  };
  /** Rows matching the filters, not rows loaded. Null while unknown. */
  matchCount?: { count: number | null; isCapped?: boolean };
  /** Controls that narrow what the table shows, on the left after Filter (a date range). */
  controls?: ReactNode;
  /** Page actions on the right: import, refresh, create. */
  actions?: ReactNode;
  /** Shown instead of the controls while rows are selected (bulk actions). */
  selectionContent?: ReactNode;
  isLoading?: boolean;
  className?: string;
};

/**
 * The one control bar every list table shares (GLOSSARY: Table toolbar): gear, search, Filter, match
 * count and page actions, with the active filters as chips underneath. State lives with the caller —
 * normally `useTableUrlState`, so the URL carries it.
 */
export const TableToolbar = ({
  settings,
  search,
  filter,
  matchCount,
  controls,
  actions,
  selectionContent,
  isLoading,
  className,
}: Readonly<TTableToolbarProps>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  // Filters a chip has just saved on its way to Advanced filter: the URL catches up a render later, so
  // the dialog starts from these rather than from the filters it would read now.
  const [advancedSeed, setAdvancedSeed] = useState<TTableFilter[] | null>(null);
  const openAdvancedFilter = (seed?: TTableFilter[]) => {
    setAdvancedSeed(seed ?? null);
    setIsAdvancedOpen(true);
  };
  const handleAdvancedOpenChange = (open: boolean) => {
    setIsAdvancedOpen(open);
    if (!open) setAdvancedSeed(null);
  };
  // A rule just picked in the simple-first Filter menu, not saved until its popover finishes it.
  const [draftPropertyId, setDraftPropertyId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // A draft's chip goes away as it is saved or dropped, and its popover's focus with it: focus moves to
  // the chip row's "+" — or, when no chip is left, to the Filter button — rather than to the page.
  const closeDraft = () => {
    setDraftPropertyId(null);
    requestAnimationFrame(() => {
      const root = rootRef.current;
      const target =
        root?.querySelector<HTMLElement>("[data-filter-add]") ??
        root?.querySelector<HTMLElement>("[data-testid=table-filter-button]");
      target?.focus();
    });
  };
  const onFilterOpen = filter?.onOpen;
  useEffect(() => {
    if (isFilterMenuOpen || isAdvancedOpen) onFilterOpen?.();
  }, [isFilterMenuOpen, isAdvancedOpen, onFilterOpen]);
  const simpleRules = Boolean(filter?.simpleRules);
  const hasRuleProperties = Boolean(
    filter?.properties.some((property) => !property.hidden && (property.ruleOperators?.length ?? 0) > 0)
  );
  const hasQuickProperties = Boolean(
    filter?.properties.some((property) => property.quick && !property.hidden)
  );

  // View switches (Show archived) ride in the same filter list for the URL, but the menu, the chips and
  // Advanced filter only ever see — and only ever replace — the filters a user set there.
  const hiddenIds = new Set(filter?.properties.filter((p) => p.hidden).map((p) => p.id) ?? []);
  const visibleProperties = filter?.properties.filter((property) => !property.hidden) ?? [];
  const visibleFilters = filter?.filters.filter((f) => !hiddenIds.has(f.property)) ?? [];
  const hiddenFilters = filter?.filters.filter((f) => hiddenIds.has(f.property)) ?? [];
  const onVisibleFiltersChange = (next: TTableFilter[]) =>
    filter?.onFiltersChange([...hiddenFilters, ...next]);
  const draftProperty = visibleProperties.find((property) => property.id === draftPropertyId);

  let countText: string | null = null;
  if (matchCount && matchCount.count !== null) {
    const formattedCount = new Intl.NumberFormat(locale).format(matchCount.count);
    countText = matchCount.isCapped
      ? t("common.table_toolbar.result_count_capped", { formattedCount })
      : t("common.table_toolbar.result_count", { count: matchCount.count, formattedCount });
  }

  return (
    <div ref={rootRef} className={cn("flex flex-col gap-2", className)}>
      <div className="flex min-h-8 items-center justify-between gap-3 max-sm:flex-wrap">
        {selectionContent ? (
          <div className="flex min-w-0 items-center">{selectionContent}</div>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            {settings && <TableSettingsPopover {...settings} />}
            {search && <ToolbarSearch {...search} />}
            {filter && (hasQuickProperties || hasRuleProperties) && (
              <FilterMenu
                properties={visibleProperties}
                filters={visibleFilters}
                onFiltersChange={onVisibleFiltersChange}
                onOpenAdvancedFilter={hasRuleProperties ? () => openAdvancedFilter() : undefined}
                onPickRuleProperty={simpleRules ? setDraftPropertyId : undefined}
                open={isFilterMenuOpen}
                onOpenChange={setIsFilterMenuOpen}
                locked={filter.locked}
                openFilters={filter.openFilters}
              />
            )}
            {controls}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-3 max-sm:shrink max-sm:flex-wrap">
          {countText && (
            <span
              className="text-sm whitespace-nowrap text-slate-500"
              aria-live="polite"
              data-testid="table-match-count">
              {countText}
            </span>
          )}
          {actions}
        </div>
      </div>

      {filter && (
        <FilterChipRow
          properties={visibleProperties}
          filters={visibleFilters}
          onFiltersChange={onVisibleFiltersChange}
          onAddFilter={() => setIsFilterMenuOpen(true)}
          onEditRules={hasRuleProperties ? openAdvancedFilter : undefined}
          simpleRules={simpleRules}
          draftProperty={draftProperty}
          onDraftClose={closeDraft}
          onClearAll={filter.onClearAll ?? (() => onVisibleFiltersChange([]))}
          clearAllLabel={filter.clearAllLabel}
          clearAllHint={filter.clearAllHint}
          scope={filter.scope}
          locked={filter.locked}
          openFilters={filter.openFilters}
          disabled={isLoading}
        />
      )}

      {filter && isAdvancedOpen && (
        <AdvancedFilterDialog
          open={isAdvancedOpen}
          onOpenChange={handleAdvancedOpenChange}
          properties={visibleProperties}
          filters={advancedSeed ?? visibleFilters}
          onFiltersChange={onVisibleFiltersChange}
        />
      )}
    </div>
  );
};
