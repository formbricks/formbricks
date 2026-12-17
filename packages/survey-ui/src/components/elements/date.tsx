import * as React from "react";
import { Calendar } from "@/components/general/calendar";
import { DateDropdowns } from "@/components/general/date-dropdowns";
import { ElementError, getElementErrorAria } from "@/components/general/element-error";
import { ElementHeader } from "@/components/general/element-header";
import {
  type TDateFormat,
  type TDatePart,
  type TDateParts,
  composeIsoDate,
  keepPickableParts,
  parseIsoDateParts,
} from "@/lib/date-parts";
import { getDateFnsLocale } from "@/lib/locale";

// Parse YYYY-MM-DD format as local date (not UTC)
const parseLocalDate = (value: string | undefined): Date | undefined => {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
};

interface DateElementProps {
  /** Unique identifier for the element container */
  elementId: string;
  /** The main element or prompt text displayed as the headline */
  headline: string;
  /** Optional descriptive text displayed below the headline */
  description?: string;
  /** Unique identifier for the date input */
  inputId: string;
  /** Current date value in ISO format (YYYY-MM-DD) */
  value?: string;
  /** Callback function called when the date value changes */
  onChange: (value: string) => void;
  /** Whether the field is required (shows asterisk indicator) */
  required?: boolean;
  /** Custom label for the required indicator */
  requiredLabel?: string;
  /** Minimum date allowed (ISO format: YYYY-MM-DD) */
  minDate?: string;
  /** Maximum date allowed (ISO format: YYYY-MM-DD) */
  maxDate?: string;
  /** Error message to display */
  errorMessage?: string;
  /** Text direction: 'ltr' (left-to-right), 'rtl' (right-to-left), or 'auto' (auto-detect from content) */
  dir?: "ltr" | "rtl" | "auto";
  /** Whether the date input is disabled */
  disabled?: boolean;
  /** Locale code for date formatting (e.g., "en-US", "de-DE", "fr-FR"). Defaults to browser locale or "en-US" */
  locale?: string;
  /** Image URL to display above the headline */
  imageUrl?: string;
  /** Alt text for the image; empty or absent marks it decorative */
  imageAltText?: string;
  /** Video URL to display above the headline */
  videoUrl?: string;
  /** "calendar" (default) shows the calendar grid; "dropdowns" shows Day, Month and Year selects */
  displayType?: "calendar" | "dropdowns";
  /** Order of the Day, Month and Year selects in "dropdowns" mode. Defaults to "M-d-y" */
  format?: TDateFormat;
  /** Placeholder and accessible name of each select in "dropdowns" mode, in the survey language */
  dateLabels?: Record<TDatePart, string>;
}

const DEFAULT_DATE_LABELS: Record<TDatePart, string> = { day: "Day", month: "Month", year: "Year" };

/** The +/-100 year window the survey renderer also falls back to when no rule bounds the range. */
const getFallbackBound = (yearOffset: number): string => {
  const year = new Date().getFullYear() + yearOffset;
  return `${String(year)}-01-01`;
};

function DateElement({
  elementId,
  headline,
  description,
  inputId,
  value,
  onChange,
  required = false,
  requiredLabel,
  minDate,
  maxDate,
  dir = "auto",
  disabled = false,
  locale = "en-US",
  errorMessage,
  imageUrl,
  imageAltText,
  videoUrl,
  displayType = "calendar",
  format = "M-d-y",
  dateLabels = DEFAULT_DATE_LABELS,
}: Readonly<DateElementProps>): React.JSX.Element {
  const errorAria = getElementErrorAria(inputId, errorMessage);

  const header = (
    <ElementHeader
      headlineId={`${inputId}-headline`}
      headline={headline}
      description={description}
      required={required}
      requiredLabel={requiredLabel}
      htmlFor={displayType === "dropdowns" ? undefined : inputId}
      imageUrl={imageUrl}
      imageAltText={imageAltText}
      videoUrl={videoUrl}
    />
  );

  if (displayType === "dropdowns") {
    return (
      <div className="w-full space-y-4" id={elementId} dir={dir}>
        {header}
        <div className="relative" data-element-input>
          <ElementError errorMessage={errorMessage} dir={dir} id={errorAria.errorId} />
          {/* A native fieldset groups the three selects under the headline; each select carries
              its own name (Day, Month, Year) and the invalid state, which selects support. */}
          <fieldset className="m-0 w-full min-w-0 border-0 p-0" aria-labelledby={`${inputId}-headline`}>
            <DateDropdownsInput
              inputId={inputId}
              value={value}
              onChange={onChange}
              minDate={minDate ?? getFallbackBound(-100)}
              maxDate={maxDate ?? getFallbackBound(100)}
              format={format}
              locale={locale}
              labels={dateLabels}
              disabled={disabled}
              required={required}
              ariaInvalid={errorAria.ariaInvalid}
              ariaDescribedBy={errorAria.ariaDescribedBy}
            />
          </fieldset>
        </div>
      </div>
    );
  }

  return (
    <CalendarDateInput
      elementId={elementId}
      inputId={inputId}
      header={header}
      value={value}
      onChange={onChange}
      required={required}
      minDate={minDate}
      maxDate={maxDate}
      dir={dir}
      disabled={disabled}
      locale={locale}
      errorMessage={errorMessage}
    />
  );
}

interface DateDropdownsInputProps {
  inputId: string;
  value?: string;
  onChange: (value: string) => void;
  minDate: string;
  maxDate: string;
  format: TDateFormat;
  locale?: string;
  labels: Record<TDatePart, string>;
  disabled: boolean;
  required: boolean;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
}

/**
 * Holds the parts picked so far. The answer stays "" until all three are picked, so a required
 * question shows its usual error and an optional one saves nothing.
 */
function DateDropdownsInput({
  inputId,
  value,
  onChange,
  minDate,
  maxDate,
  format,
  locale,
  labels,
  disabled,
  required,
  ariaInvalid,
  ariaDescribedBy,
}: Readonly<DateDropdownsInputProps>): React.JSX.Element {
  const bounds = React.useMemo(() => ({ minDate, maxDate }), [minDate, maxDate]);
  const [parts, setParts] = React.useState<TDateParts>(() => parseIsoDateParts(value));

  // Follow a value set from outside (a restored answer, a reset), during render as the calendar does.
  // A partial pick emits "", so "" only clears the parts when they formed a complete date.
  const [syncedValue, setSyncedValue] = React.useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    const composed = composeIsoDate(parts);
    if (value && value !== composed) setParts(parseIsoDateParts(value));
    if (!value && composed) setParts({});
  }

  // Bounds can move under a picked date (relative rules re-anchor at local midnight), and a restored
  // answer may not be an ISO date at all: show only what is still pickable.
  const pickableParts = keepPickableParts(parts, bounds);
  const visibleValue = composeIsoDate(pickableParts);

  // The answer must match what the selects show: once a part is hidden, the stored date is no
  // longer the respondent's pick, so it empties and the question reads as unanswered.
  React.useEffect(() => {
    if (value && value !== visibleValue) onChange("");
  }, [value, visibleValue, onChange]);

  const handlePartChange = (part: TDatePart, partValue: number | undefined): void => {
    const next = keepPickableParts({ ...pickableParts, [part]: partValue }, bounds);
    setParts(next);
    const nextValue = composeIsoDate(next);
    setSyncedValue(nextValue);
    if (nextValue !== (value ?? "")) onChange(nextValue);
  };

  return (
    <DateDropdowns
      inputId={inputId}
      parts={pickableParts}
      onPartChange={handlePartChange}
      bounds={bounds}
      format={format}
      locale={locale}
      labels={labels}
      disabled={disabled}
      required={required}
      ariaInvalid={ariaInvalid}
      ariaDescribedBy={ariaDescribedBy}
    />
  );
}

interface CalendarDateInputProps {
  elementId: string;
  inputId: string;
  header: React.ReactNode;
  value?: string;
  onChange: (value: string) => void;
  required: boolean;
  minDate?: string;
  maxDate?: string;
  dir: "ltr" | "rtl" | "auto";
  disabled: boolean;
  locale: string;
  errorMessage?: string;
}

function CalendarDateInput({
  elementId,
  inputId,
  header,
  value,
  onChange,
  required,
  minDate,
  maxDate,
  dir,
  disabled,
  locale,
  errorMessage,
}: Readonly<CalendarDateInputProps>): React.JSX.Element {
  const errorAria = getElementErrorAria(inputId, errorMessage);

  // Initialize date from value string, parsing as local time to avoid timezone issues
  const [date, setDate] = React.useState<Date | undefined>(() => parseLocalDate(value));

  // Sync date state when the value prop changes, during render rather than in an effect, so the
  // calendar never paints a frame with the previous date.
  const [syncedValue, setSyncedValue] = React.useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    const newDate = parseLocalDate(value);
    // Only update if the date actually changed to avoid unnecessary re-renders
    if (newDate?.getTime() !== date?.getTime()) {
      setDate(newDate);
    }
  }

  // Convert Date to ISO string (YYYY-MM-DD) when date changes
  const handleDateSelect = (selectedDate: Date | undefined): void => {
    setDate(selectedDate);
    if (selectedDate) {
      // Convert to ISO format (YYYY-MM-DD) using local time to avoid timezone issues
      const year = String(selectedDate.getFullYear());
      const month = String(selectedDate.getMonth() + 1).padStart(2, "0");
      const day = String(selectedDate.getDate()).padStart(2, "0");
      const isoString = `${year}-${month}-${day}`;
      onChange(isoString);
    } else {
      onChange("");
    }
  };

  // Get locale for date formatting
  const dateLocale = React.useMemo(() => {
    return locale ? getDateFnsLocale(locale) : undefined;
  }, [locale]);

  const startMonth = React.useMemo(() => {
    if (!minDate) return undefined;
    try {
      const [year, month, day] = minDate.split("-").map(Number);
      return new Date(year, month - 1, day);
    } catch {
      return undefined;
    }
  }, [minDate]);

  const endMonth = React.useMemo(() => {
    if (!maxDate) return undefined;
    try {
      const [year, month, day] = maxDate.split("-").map(Number);
      return new Date(year, month - 1, day);
    } catch {
      return undefined;
    }
  }, [maxDate]);

  // Create disabled function for date restrictions
  const isDateDisabled = React.useCallback(
    (dateToCheck: Date): boolean => {
      if (disabled) return true;

      const checkAtMidnight = new Date(
        dateToCheck.getFullYear(),
        dateToCheck.getMonth(),
        dateToCheck.getDate()
      );

      if (startMonth) {
        const minAtMidnight = new Date(startMonth.getFullYear(), startMonth.getMonth(), startMonth.getDate());
        if (checkAtMidnight < minAtMidnight) return true;
      }

      if (endMonth) {
        const maxAtMidnight = new Date(endMonth.getFullYear(), endMonth.getMonth(), endMonth.getDate());
        if (checkAtMidnight > maxAtMidnight) return true;
      }
      return false;
    },
    [disabled, endMonth, startMonth]
  );

  return (
    <div className="w-full space-y-4" id={elementId} dir={dir}>
      {header}

      <div className="relative" data-element-input>
        <ElementError errorMessage={errorMessage} dir={dir} id={errorAria.errorId} />
        {/* Calendar - Always visible. The value is picked from a grid of day buttons, so there is
            no single native control to flag: a native <fieldset> wraps them and carries the invalid
            state. It is named by the headline via aria-labelledby rather than a <legend>, so the
            headline's media/required badge are not nested in invalid block content;
            m-0/p-0/border-0/min-w-0 reset the fieldset UA defaults so it lays out like a plain div.

            The fieldset's role is still "group", which ARIA 1.2 does not give aria-invalid (it was
            global in 1.1, and the native element only keeps the lint rule quiet — it does not make
            the attribute supported). The day cells belong to the Calendar's own grid, so there is
            no accurate role to swap in here. aria-invalid stays as a best-effort hook; the live
            region above plus the focus move are what actually announce the failure. */}
        <fieldset
          className="m-0 w-full min-w-0 border-0 p-0"
          aria-labelledby={`${inputId}-headline`}
          aria-invalid={errorAria.ariaInvalid}
          aria-describedby={errorAria.ariaDescribedBy}>
          <Calendar
            mode="single"
            selected={date}
            defaultMonth={date}
            captionLayout="dropdown"
            startMonth={startMonth}
            endMonth={endMonth}
            disabled={isDateDisabled}
            onSelect={handleDateSelect}
            locale={dateLocale}
            required={required}
            className="rounded-input border-input-border bg-input-bg text-input-text shadow-input mx-auto h-[stretch] w-full max-w-[25rem] border"
          />
        </fieldset>
      </div>
    </div>
  );
}

export { DateElement };
export type { DateElementProps };
