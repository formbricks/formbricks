import { ChevronDown } from "lucide-react";
import * as React from "react";
import {
  type TDateBounds,
  type TDateFormat,
  type TDatePart,
  type TDateParts,
  formatDatePartNumber,
  getDatePartOptions,
  getDatePartOrder,
  getMonthNames,
} from "@/lib/date-parts";
import { FB_PART } from "@/lib/parts";
import { cn } from "@/lib/utils";

interface DateDropdownsProps {
  inputId: string;
  /** The parts picked so far, already narrowed to what the bounds allow. */
  parts: TDateParts;
  onPartChange: (part: TDatePart, value: number | undefined) => void;
  bounds: TDateBounds;
  format: TDateFormat;
  locale?: string;
  /** Placeholder and accessible name of each select, in the survey language. */
  labels: Record<TDatePart, string>;
  disabled?: boolean;
  /** A required question marks each select required for assistive tech. */
  required?: boolean;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
}

const PART_WIDTH_CLASSES: Record<TDatePart, string> = {
  day: "min-w-[5rem] flex-1",
  month: "min-w-[8rem] flex-[2]",
  year: "min-w-[6rem] flex-1",
};

/**
 * Day, Month and Year as three native selects in the question's `format` order. Native selects keep
 * the OS picker on phones, typeahead on desktop, and need no popover portal inside SDK embeds. Each
 * select only offers what `getDatePartOptions` allows for the parts picked so far.
 */
function DateDropdowns({
  inputId,
  parts,
  onPartChange,
  bounds,
  format,
  locale,
  labels,
  disabled = false,
  required = false,
  ariaInvalid,
  ariaDescribedBy,
}: Readonly<DateDropdownsProps>): React.JSX.Element {
  const options = getDatePartOptions(parts, bounds);
  const monthNames = React.useMemo(() => getMonthNames(locale), [locale]);

  const optionsFor = (part: TDatePart): { value: number; label: string }[] => {
    switch (part) {
      case "year":
        return options.years.map((year) => ({ value: year, label: formatDatePartNumber(year, locale) }));
      case "month":
        return options.months.map((month) => ({ value: month, label: monthNames[month - 1] }));
      case "day":
        return options.days.map((day) => ({ value: day, label: formatDatePartNumber(day, locale) }));
    }
    const unhandledPart: never = part;
    throw new Error(`Unhandled date part: ${String(unhandledPart)}`);
  };

  return (
    <div className="flex w-full flex-wrap gap-2">
      {getDatePartOrder(format).map((part) => (
        // Minimum widths keep "2008" and long month names readable; narrower containers wrap.
        <div key={part} className={cn("relative", PART_WIDTH_CLASSES[part])}>
          <select
            id={`${inputId}-${part}`}
            aria-label={labels[part]}
            aria-invalid={ariaInvalid}
            aria-required={required}
            aria-describedby={ariaDescribedBy}
            disabled={disabled}
            data-fb-part={FB_PART.dropdown}
            value={parts[part] === undefined ? "" : String(parts[part])}
            onChange={(event) => {
              const { value } = event.currentTarget;
              onPartChange(part, value === "" ? undefined : Number(value));
            }}
            className={cn(
              "w-full min-w-0 cursor-pointer appearance-none truncate border outline-none",
              "min-h-input bg-input-bg border-input-border rounded-input shadow-input",
              "font-input font-input-weight text-input-text [font-size:var(--fb-input-font-size)]",
              "py-input-y ps-input-x pe-8",
              "focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]",
              "aria-invalid:ring-destructive/20 aria-invalid:border-destructive",
              "disabled:cursor-not-allowed disabled:opacity-50"
            )}>
            <option value="">{labels[part]}</option>
            {optionsFor(part).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="text-input-text pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 opacity-50"
          />
        </div>
      ))}
    </div>
  );
}

export { DateDropdowns };
export type { DateDropdownsProps };
