"use client";

import { forwardRef } from "react";
import { cn } from "@/lib/cn";
import { formatBackupCodeInput } from "@/modules/ee/two-factor-auth/lib/backup-code-input";
import { Input, type InputProps } from "@/modules/ui/components/input";

type BackupCodeInputProps = Omit<InputProps, "value" | "onChange"> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
};

/**
 * A backup-code field that groups what the user types as `xxxx-xxxx-xxxx-xxxx`, or keeps their own
 * `xxxxx-xxxxx` grouping for an old code. The server cleans the code up again, so this is only for reading.
 */
export const BackupCodeInput = forwardRef<HTMLInputElement, BackupCodeInputProps>(
  ({ value, onChange, className, ...props }, ref) => (
    <Input
      ref={ref}
      {...props}
      value={value}
      onChange={(event) => onChange(formatBackupCodeInput(event.target.value))}
      autoComplete="one-time-code"
      autoCapitalize="none"
      spellCheck={false}
      inputMode="text"
      placeholder="xxxx-xxxx-xxxx-xxxx"
      className={cn("font-mono", className)}
    />
  )
);
BackupCodeInput.displayName = "BackupCodeInput";
