"use client";

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { chartFieldValuesQuery } from "@/modules/ee/analysis/charts/hooks/chart-field-values-query";
import {
  findStaleTopicValues,
  getTopicValueGroups,
  topicValuesToVerify,
} from "@/modules/ee/analysis/charts/lib/topic-fields";
import { QUESTION_LABEL_DIMENSION_ID } from "@/modules/ee/analysis/lib/dimension-value-lookup";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { FieldTypeIcon } from "@/modules/ee/unify-feedback/lib/field-type-icons";
import { formatFieldTypeLabel } from "@/modules/ee/unify-feedback/lib/utils";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/modules/ui/components/command";
import { Input } from "@/modules/ui/components/input";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { cn } from "@/modules/ui/lib/utils";

/** One value, or (`multiple`) several: as `equals` on a topic field keeps the records of any of them. */
type TFilterValueSelection =
  | { multiple?: false; value: string; onChange: (value: string | null) => void }
  | { multiple: true; values: readonly string[]; onChange: (values: string[]) => void };

type FilterValueComboboxProps = {
  workspaceId: string;
  feedbackDirectoryId: string;
  dimension: string;
} & TFilterValueSelection;

const SEARCH_DEBOUNCE_MS = 250;

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);

  return debouncedValue;
}

const getPickedValues = (selection: TFilterValueSelection): string[] => {
  if (selection.multiple) return [...selection.values];
  return selection.value ? [selection.value] : [];
};

/**
 * Pick-list for a filter value, backed by the distinct stored values of a low-cardinality
 * string dimension. Selecting a real stored value guarantees an exact match for the
 * `equals` / `notEquals` operators (no casing/whitespace drift). Search narrows results
 * server-side so dimensions with more than the lookup cap stay usable.
 *
 * For the question-label dimension each value also carries its field type, rendered as the
 * question-type icon so questions are recognizable at a glance.
 *
 * A topic field's values are the dataset's current labels, subtopics nested under their topic. A picked
 * value that is no longer among them (renamed or regenerated since the filter was saved) is flagged and
 * can be taken off.
 */
export function FilterValueCombobox(props: Readonly<FilterValueComboboxProps>) {
  const { t } = useTranslation();
  const { workspaceId, feedbackDirectoryId, dimension } = props;
  const isTopicField = isTopicDimensionId(dimension);
  const picked = getPickedValues(props);

  // The whole first page, unnarrowed by the search, is what a picked topic is checked against.
  const { data: currentValues } = useQuery(
    chartFieldValuesQuery({
      workspaceId,
      datasetId: feedbackDirectoryId,
      field: dimension,
      enabled: isTopicField,
    })
  );
  const current = currentValues?.map((item) => item.value);
  // A long taxonomy's first page may not reach a picked topic: it is searched for by its own name.
  const toVerify = isTopicField ? topicValuesToVerify(picked, current) : [];
  const verified = useQueries({
    queries: toVerify.map((value) =>
      chartFieldValuesQuery({ workspaceId, datasetId: feedbackDirectoryId, field: dimension, search: value })
    ),
  }).map((result) => result.data?.map((item) => item.value));
  const verifiedByValue = new Map(
    toVerify.flatMap((value, index) => {
      const found = verified[index];
      return found ? [[value, found] as const] : [];
    })
  );
  const staleValues = isTopicField ? findStaleTopicValues(picked, current, verifiedByValue) : [];
  const onPick = (item: string) => {
    if (!props.multiple) {
      props.onChange(item);
      return;
    }
    props.onChange(
      props.values.includes(item) ? props.values.filter((value) => value !== item) : [...props.values, item]
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FilterValuePicker
        workspaceId={workspaceId}
        feedbackDirectoryId={feedbackDirectoryId}
        dimension={dimension}
        isTopicField={isTopicField}
        picked={picked}
        staleValues={staleValues}
        onPick={onPick}
        closesOnPick={!props.multiple}
      />
      {staleValues.length > 0 && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>
            {t("workspace.analysis.charts.topic_values_not_current", { values: staleValues.join(", ") })}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function FilterValuePicker({
  workspaceId,
  feedbackDirectoryId,
  dimension,
  isTopicField,
  picked,
  staleValues,
  onPick,
  closesOnPick,
}: Readonly<{
  workspaceId: string;
  feedbackDirectoryId: string;
  dimension: string;
  isTopicField: boolean;
  picked: string[];
  staleValues: string[];
  onPick: (value: string) => void;
  closesOnPick: boolean;
}>) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const trimmedSearch = search.trim();
  const debouncedSearch = useDebounce(trimmedSearch, SEARCH_DEBOUNCE_MS);

  // Only the question-label lookup carries a field type per value, so it is the only
  // list that can show question-type icons.
  const showFieldTypeIcons = dimension === QUESTION_LABEL_DIMENSION_ID;

  const {
    data: values = [],
    isLoading,
    error,
  } = useQuery({
    ...chartFieldValuesQuery({
      workspaceId,
      datasetId: feedbackDirectoryId,
      field: dimension,
      search: debouncedSearch,
      enabled: open,
    }),
    placeholderData: keepPreviousData,
  });

  // Reset the transient search term whenever the popover closes.
  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setSearch("");
  };

  // A topic field nests its subtopics under their topic; every other field is one flat list.
  const valueGroups = isTopicField
    ? getTopicValueGroups(
        dimension,
        values.map((item) => item.value).filter((item) => !staleValues.includes(item))
      )
    : [{ heading: undefined, options: values.map((item) => ({ value: item.value, label: item.value })) }];
  const fieldTypeOf = new Map(values.map((item) => [item.value, item.fieldType]));

  const toggle = (item: string) => {
    onPick(item);
    if (closesOnPick) handleOpenChange(false);
  };
  const triggerLabel = picked.join(", ");

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              handleOpenChange(false);
            }
          }}
          className={cn(
            // Fills its cell in the conditions editor row at the same height as the operand
            // comboboxes beside it.
            "flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-slate-400 focus:ring-offset-1 focus:outline-hidden hover:enabled:border-slate-400 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:ring-2 data-[state=open]:ring-slate-400 data-[state=open]:ring-offset-1"
          )}>
          <span
            className={cn("truncate", !triggerLabel && "text-slate-500")}
            title={triggerLabel || undefined}>
            {triggerLabel || t("workspace.analysis.charts.select_value")}
          </span>
          {staleValues.length > 0 && <TriangleAlertIcon className="size-4 shrink-0 text-amber-600" />}
          <ChevronDownIcon className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden border-slate-300 p-0"
        align="start"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onWheel={(event) => {
          const list = listRef.current;
          if (!list?.contains(event.target as Node)) return;

          const { scrollTop, scrollHeight, clientHeight } = list;
          const canScrollUp = scrollTop > 0;
          const canScrollDown = scrollTop + clientHeight < scrollHeight;

          if ((event.deltaY > 0 && canScrollDown) || (event.deltaY < 0 && canScrollUp)) {
            list.scrollTop += event.deltaY;
            event.preventDefault();
          }
        }}>
        <Command shouldFilter={false} className="overflow-hidden">
          <div className="shrink-0 border-b border-slate-200 px-3 py-2">
            <Input
              type="search"
              placeholder={t("workspace.analysis.charts.search_value")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8 border-none bg-transparent p-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
            />
          </div>
          <div
            ref={listRef}
            id={listboxId}
            className="max-h-[280px] min-h-0 overflow-y-auto overscroll-contain p-1">
            <CommandList className="max-h-none overflow-visible border-0 bg-transparent p-0 shadow-none">
              {isLoading && (
                <div className="py-6">
                  <LoadingSpinner className="h-5 w-5" />
                </div>
              )}
              {!isLoading && error && (
                <div className="py-6 text-center text-sm text-red-500">{error.message}</div>
              )}
              {!isLoading && !error && (
                <CommandEmpty>{t("workspace.analysis.charts.no_values_found")}</CommandEmpty>
              )}
              {!isLoading && !error && staleValues.length > 0 && (
                <CommandGroup
                  className="overflow-visible"
                  heading={t("workspace.analysis.charts.topic_values_not_current_group")}>
                  {staleValues.map((item) => (
                    <CommandItem key={item} value={item} className="gap-2" onSelect={() => toggle(item)}>
                      <span className="flex-1 truncate font-medium text-amber-700" title={item}>
                        {item}
                      </span>
                      <CheckIcon className="ml-auto size-4 shrink-0" />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {!isLoading &&
                !error &&
                valueGroups.map((group) => (
                  <CommandGroup
                    key={group.heading ?? ""}
                    className="overflow-visible"
                    heading={group.heading}>
                    {group.options.map((item) => {
                      const isSelected = picked.includes(item.value);
                      const fieldType = fieldTypeOf.get(item.value);

                      // Three columns: type icon, label, and the tick — which only renders when
                      // selected and sits on the right, so an unselected row spends none of its
                      // width on an empty checkmark gutter.
                      return (
                        <CommandItem
                          key={item.value}
                          value={item.value}
                          className="gap-2"
                          onSelect={() => toggle(item.value)}>
                          {showFieldTypeIcons && (
                            <FieldTypeIcon
                              fieldType={fieldType}
                              className={cn(
                                "size-4 shrink-0",
                                isSelected ? "text-slate-900" : "text-slate-500"
                              )}
                              aria-label={fieldType ? formatFieldTypeLabel(fieldType, t) : undefined}
                            />
                          )}
                          <span
                            className={cn("flex-1 truncate", isSelected && "font-medium text-slate-900")}
                            title={item.value}>
                            {item.label}
                          </span>
                          {isSelected && <CheckIcon className="ml-auto size-4 shrink-0" />}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ))}
            </CommandList>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
