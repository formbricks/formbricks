"use client";

import { CheckIcon, LockIcon, type LucideIcon, PinIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { InfoTooltip } from "@/modules/ui/components/info-tooltip";
import { Label } from "@/modules/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/modules/ui/components/select";
import type { TFilterScope } from "../lib/types";

/** A filter of one's own has none, on its chip as here. */
export const FILTER_SCOPE_ICON: Partial<Record<TFilterScope, LucideIcon>> = {
  open: PinIcon,
  locked: LockIcon,
};

/**
 * Who a filter applies to, set in its popover by whoever may share it with everyone. `canPin` is false for a
 * filter without a value to pick ("is set"), which can be locked but not pinned.
 */
export const FilterScopeSelect = ({
  value,
  onChange,
  canPin,
}: Readonly<{ value: TFilterScope; onChange: (scope: TFilterScope) => void; canPin: boolean }>) => {
  const { t } = useTranslation();
  const id = useId();
  const options: { scope: TFilterScope; label: string; description: string; disabled?: boolean }[] = [
    {
      scope: "own",
      label: t("common.table_toolbar.scope_own"),
      description: t("common.table_toolbar.scope_own_description"),
    },
    {
      scope: "open",
      label: t("common.table_toolbar.scope_open"),
      description: canPin
        ? t("common.table_toolbar.scope_open_description")
        : t("common.table_toolbar.scope_open_needs_value"),
      disabled: !canPin,
    },
    {
      scope: "locked",
      label: t("common.table_toolbar.scope_locked"),
      description: t("common.table_toolbar.scope_locked_description"),
    },
  ];
  const selected = options.find(({ scope }) => scope === value) ?? options[0];
  const SelectedIcon = FILTER_SCOPE_ICON[selected.scope];

  return (
    <div className="mt-1 flex flex-col gap-1 border-t border-slate-100 pt-3">
      <div className="flex items-center gap-1">
        <Label htmlFor={id} className="text-xs">
          {t("common.table_toolbar.who_sees_it")}
        </Label>
        <InfoTooltip label={t("common.table_toolbar.about_who_sees_it")}>
          <ul className="flex flex-col gap-1.5">
            {options.map(({ scope, label, description }) => (
              <li key={scope}>
                <span className="font-semibold">{label}:</span> {description}
              </li>
            ))}
          </ul>
        </InfoTooltip>
      </div>
      <Select value={value} onValueChange={(scope) => onChange(scope as TFilterScope)}>
        <SelectTrigger id={id} className="bg-white">
          <span className="flex min-w-0 items-center gap-2">
            {SelectedIcon && <SelectedIcon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />}
            <span className="truncate">{selected.label}</span>
          </span>
        </SelectTrigger>
        <SelectContent className="w-(--radix-select-trigger-width)">
          {options.map(({ scope, label, description, disabled }) => {
            const Icon = FILTER_SCOPE_ICON[scope];
            return (
              <SelectItem key={scope} value={scope} disabled={disabled} textValue={label}>
                <span className="flex items-start gap-2">
                  {Icon ? (
                    <Icon className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
                  ) : (
                    <span className="size-4 shrink-0" aria-hidden="true" />
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span>{label}</span>
                    <span className="text-xs font-normal text-slate-500">{description}</span>
                  </span>
                  {scope === value && (
                    <CheckIcon className="mt-0.5 ml-auto size-4 shrink-0 text-slate-700" aria-hidden="true" />
                  )}
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );
};
