"use client";

import { useMemo } from "react";
import { InputCombobox, type TComboboxOption } from "@/modules/ui/components/input-combo-box";

/** The zone listed first. A caller that stores "no setting" as UTC can give it a label of its own. */
export const UTC_TIME_ZONE = "UTC";

/** Every IANA zone name the browser knows, as the organization settings and the Schedule trigger list them. */
const IANA_TIME_ZONES = Intl.supportedValuesOf("timeZone").filter((timeZone) => timeZone !== UTC_TIME_ZONE);

interface TimeZoneComboboxProps {
  readonly id: string;
  readonly value: string;
  readonly onChangeValue: (timeZone: string) => void;
  /** The UTC entry's label, e.g. "UTC (default)" where UTC means the setting is empty. */
  readonly utcLabel?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
}

/**
 * A searchable list of IANA time zone names, UTC first. Shared by the organization's display time zone
 * and the Workflows Schedule trigger, so both offer the same zones in the same way.
 */
export const TimeZoneCombobox = ({
  id,
  value,
  onChangeValue,
  utcLabel = UTC_TIME_ZONE,
  placeholder,
  disabled,
  ...aria
}: TimeZoneComboboxProps) => {
  const options = useMemo<TComboboxOption[]>(
    () => [
      { label: utcLabel, value: UTC_TIME_ZONE },
      ...IANA_TIME_ZONES.map((timeZone) => ({ label: timeZone, value: timeZone })),
    ],
    [utcLabel]
  );

  return (
    <InputCombobox
      id={id}
      showSearch
      options={options}
      value={value}
      onChangeValue={(next) => onChangeValue(String(next))}
      placeholder={placeholder}
      disabled={disabled}
      {...aria}
    />
  );
};
