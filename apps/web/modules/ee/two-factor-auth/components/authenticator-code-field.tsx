"use client";

import { type Ref, useId, useImperativeHandle, useRef } from "react";
import { AUTHENTICATOR_CODE_LENGTH } from "@/modules/ee/two-factor-auth/lib/validate-two-factor-forms";
import { OTPInput } from "@/modules/ui/components/otp-input";

interface AuthenticatorCodeFieldProps {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly disabled?: boolean;
  /** A Controller's `field.ref`, so `form.setFocus` puts the cursor in the first box after a wrong code. */
  readonly ref?: Ref<{ focus: () => void }>;
}

/**
 * The six-digit authenticator code, as one fieldset of digit boxes. The boxes carry their own
 * "digit n of 6" names; the legend names the group and the hint and error describe it.
 */
export const AuthenticatorCodeField = ({
  label,
  hint,
  value,
  onChange,
  error,
  disabled,
  ref,
}: AuthenticatorCodeFieldProps) => {
  const id = useId();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  useImperativeHandle(ref, () => ({
    focus: () => fieldsetRef.current?.querySelector("input")?.focus(),
  }));

  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset ref={fieldsetRef} className="flex flex-col gap-2" aria-describedby={describedBy}>
      <legend className="mb-2 text-sm font-medium text-slate-800">{label}</legend>
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-slate-500">
          {hint}
        </p>
      )}
      <OTPInput
        value={value}
        valueLength={AUTHENTICATOR_CODE_LENGTH}
        onChange={onChange}
        disabled={disabled}
        containerClassName="justify-start"
      />
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-sm text-error"
          data-testid="authenticator-code-error">
          {error}
        </p>
      )}
    </fieldset>
  );
};
