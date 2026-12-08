"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import type { TKnowledgeGraphChoicePage } from "../lib/api-client";
import { KNOWLEDGE_GRAPH_LIMITS } from "../lib/document";

type TChoiceQuery<TType extends string> = { type: TType; search: string; after?: string };

export const KnowledgeGraphSelectionPicker = <TType extends string>({
  types,
  labels,
  disabled,
  queryKey,
  load,
  onReview,
}: Readonly<{
  types: readonly [{ value: TType; label: string }, ...{ value: TType; label: string }[]];
  labels: { type: string; search: string; empty: string; selection: string; review: string };
  disabled: boolean;
  queryKey: (query: TChoiceQuery<TType>) => readonly unknown[];
  load: (query: TChoiceQuery<TType>, signal: AbortSignal) => Promise<TKnowledgeGraphChoicePage>;
  onReview: (target: { type: TType; id: string; name: string }) => void;
}>) => {
  const { t } = useTranslation();
  const prefix = useId();
  const [type, setType] = useState<TType>(types[0].value);
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [selection, setSelection] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const searching = search.trim() !== debouncedSearch;
  const after = cursors.at(-1);
  const targets = useQuery({
    queryKey: queryKey({ type, search: debouncedSearch, after }),
    queryFn: ({ signal }) => load({ type, search: debouncedSearch, after }, signal),
    enabled: !searching,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const busy = disabled || searching || targets.isFetching;
  const resetSelection = () => {
    setCursors([]);
    setSelection("");
  };
  return (
    <div className="space-y-4">
      <Label htmlFor={`${prefix}-type`}>{labels.type}</Label>
      <Select
        value={type}
        disabled={disabled}
        onValueChange={(value) => {
          const choice = types.find((option) => option.value === value);
          if (!choice) return;
          setType(choice.value);
          setSearch("");
          resetSelection();
        }}>
        <SelectTrigger id={`${prefix}-type`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {types.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Label htmlFor={`${prefix}-search`}>{labels.search}</Label>
      <Input
        id={`${prefix}-search`}
        value={search}
        maxLength={KNOWLEDGE_GRAPH_LIMITS.selectionSearchCharacters}
        disabled={disabled}
        onChange={(event) => {
          setSearch(event.target.value);
          resetSelection();
        }}
      />
      {(targets.isFetching || searching) && <output>{t("common.loading")}</output>}
      {targets.isError && (
        <p role="alert">{getV3ApiErrorMessage(targets.error, t("knowledge_graphs.load_failed"))}</p>
      )}
      {targets.data && (
        <>
          {targets.data.items.length === 0 && <p className="text-sm text-slate-500">{labels.empty}</p>}
          <RadioGroup
            value={selection}
            onValueChange={setSelection}
            disabled={busy}
            aria-label={labels.selection}
            className="max-h-64 space-y-2 overflow-y-auto">
            {targets.data.items.map((target) => (
              <div key={target.id} className="flex items-center gap-3 rounded-md border border-slate-200 p-3">
                <RadioGroupItem value={target.id} id={`${prefix}-${target.id}`} />
                <Label htmlFor={`${prefix}-${target.id}`} className="min-w-0 cursor-pointer break-words">
                  <span className="block">{target.name}</span>
                  <span className="block text-xs text-slate-500">{target.id}</span>
                </Label>
              </div>
            ))}
          </RadioGroup>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy || cursors.length === 0}
              onClick={() => {
                setSelection("");
                setCursors(cursors.slice(0, -1));
              }}>
              {t("common.back")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy || !targets.data.nextCursor}
              onClick={() => {
                const nextCursor = targets.data?.nextCursor;
                if (!nextCursor) return;
                setSelection("");
                setCursors([...cursors, nextCursor]);
              }}>
              {t("common.next")}
            </Button>
          </div>
        </>
      )}
      <Button
        type="button"
        disabled={busy || !targets.data?.items.some(({ id }) => id === selection) || targets.isError}
        onClick={() => {
          const selected = targets.data?.items.find(({ id }) => id === selection);
          if (selected) onReview({ type, ...selected });
        }}>
        {labels.review}
      </Button>
    </div>
  );
};
