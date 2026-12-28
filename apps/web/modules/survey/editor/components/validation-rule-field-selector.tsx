"use client";

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface ValidationRuleFieldSelectorProps<TField extends string> {
  value: TField | undefined;
  onChange: (value: TField | undefined) => void;
  fieldOptions: { value: TField; label: string }[];
  className?: string;
}

export const ValidationRuleFieldSelector = <TField extends string>({
  value,
  onChange,
  fieldOptions,
  className,
}: Readonly<ValidationRuleFieldSelectorProps<TField>>) => {
  const { t } = useTranslation();

  return (
    <Select value={value ?? ""} onValueChange={(val) => onChange(val ? (val as TField) : undefined)}>
      {/* w-auto for the same reason as the other row children: no field of an address, contact info or
          form question takes a date rule, so this never appears on the wrapping date row. */}
      <SelectTrigger className={cn("h-9 w-auto min-w-0 grow bg-white", className)}>
        <SelectValue placeholder={t("workspace.surveys.edit.select_field")} />
      </SelectTrigger>
      <SelectContent>
        {fieldOptions.map((field) => (
          <SelectItem key={field.value} value={field.value}>
            {field.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};
