import React, { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Input } from "@/modules/ui/components/input";
import { getPastedCode } from "./pasted-code";
import { getTabbableIndex } from "./tabbable-index";
import { adoptCodeTypedBeforeHydration } from "./typed-before-hydration";

export type OTPInputProps = {
  readonly value: string;
  readonly valueLength: number;
  readonly onChange: (value: string) => void;
  readonly containerClassName?: string;
  readonly inputBoxClassName?: string;
  readonly disabled?: boolean;
  /** Set on every digit box, so a screen reader announces the error state on whichever box has focus. */
  readonly "aria-invalid"?: boolean;
  /** IDs of the hint and error text, set on every digit box for the same reason. */
  readonly "aria-describedby"?: string;
};

const RE_DIGIT = /^\d+$/;

export const OTPInput = ({
  value,
  valueLength,
  onChange,
  containerClassName,
  inputBoxClassName,
  disabled,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: OTPInputProps) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);

  // Digits typed before hydration never reached `onChange` (ENG-8245): adopt them once, on mount.
  // The value and handler at mount are kept in refs, so later renders don't re-run it.
  const valueAtMountRef = useRef(value);
  const onChangeAtMountRef = useRef(onChange);
  useEffect(() => {
    adoptCodeTypedBeforeHydration({
      boxes: Array.from(containerRef.current?.querySelectorAll("input") ?? []),
      value: valueAtMountRef.current,
      valueLength,
      onChange: onChangeAtMountRef.current,
      nextFrame: (callback) => requestAnimationFrame(callback),
    });
  }, [valueLength]);

  const valueItems = useMemo(() => {
    const valueArray = value.split("");
    const items: Array<string> = [];

    for (let i = 0; i < valueLength; i++) {
      const char = valueArray[i];

      if (RE_DIGIT.test(char)) {
        items.push(char);
      } else {
        items.push("");
      }
    }

    return items;
  }, [value, valueLength]);

  const focusToNextInput = (target: HTMLElement) => {
    const nextElementSibling = target.nextElementSibling as HTMLInputElement | null;

    if (nextElementSibling) {
      nextElementSibling.focus();
    }
  };
  const focusToPrevInput = (target: HTMLElement) => {
    const previousElementSibling = target.previousElementSibling as HTMLInputElement | null;

    if (previousElementSibling) {
      previousElementSibling.focus();
    }
  };
  // A pasted or autofilled code. Focus moves to the last box, not off the field, so Enter still submits the
  // form. After React has rendered the digits: earlier boxes are still empty in the DOM now, and
  // `inputOnFocus` would send focus back to the first of them.
  const fillWithCode = (code: string, target: HTMLElement) => {
    onChange(code);
    const lastBox = target.parentElement?.lastElementChild as HTMLInputElement | null | undefined;
    requestAnimationFrame(() => lastBox?.focus());
  };
  const inputOnChange = (e: React.ChangeEvent<HTMLInputElement>, idx: number) => {
    const target = e.target;
    let targetValue = target.value.trim();
    const isTargetValueDigit = RE_DIGIT.test(targetValue);

    if (!isTargetValueDigit && targetValue !== "") {
      return;
    }

    const nextInputEl = target.nextElementSibling as HTMLInputElement | null;

    // only delete digit if next input element has no value
    if (!isTargetValueDigit && nextInputEl && nextInputEl.value !== "") {
      return;
    }

    targetValue = isTargetValueDigit ? targetValue : " ";

    const targetValueLength = targetValue.length;

    if (targetValueLength === 1) {
      const newValue = value.substring(0, idx) + targetValue + value.substring(idx + 1);

      onChange(newValue);

      if (!isTargetValueDigit) {
        return;
      }

      focusToNextInput(target);
    } else if (targetValueLength === valueLength) {
      fillWithCode(targetValue, target);
    }
  };
  // A paste is read from the clipboard rather than from the box: the change handler sees only what fits in
  // `maxLength` and rejects anything not all digits, so `123 456` or a paste over selected text would be
  // lost or cut short. Text that holds no code of this length pastes as usual.
  const inputOnPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const code = getPastedCode(e.clipboardData.getData("text"), valueLength);
    if (code === null) return;
    e.preventDefault();
    fillWithCode(code, e.currentTarget);
  };
  const inputOnKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const { key } = e;
    const target = e.target as HTMLInputElement;

    if (key === "ArrowRight" || key === "ArrowDown") {
      e.preventDefault();
      return focusToNextInput(target);
    }

    if (key === "ArrowLeft" || key === "ArrowUp") {
      e.preventDefault();
      return focusToPrevInput(target);
    }

    const targetValue = target.value;

    // keep the selection range position
    // if the same digit was typed
    target.setSelectionRange(0, targetValue.length);

    if (e.key !== "Backspace" || targetValue !== "") {
      return;
    }

    focusToPrevInput(target);
  };
  // Roving tabindex (WAI-ARIA APG, composite widgets): only the box being filled is in the tab order, so
  // Tab enters the group there and the next Tab leaves it; the arrow keys move inside. With every box
  // tabbable, Tab from an empty first box landed on the second, which `inputOnFocus` sends straight back:
  // a keyboard trap (WCAG 2.1.2) that kept keyboard users from the controls after the code.
  const tabbableIndex = getTabbableIndex(valueItems);

  const inputOnFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    const { target } = e;

    // keep focusing back until previous input
    // element has value
    const prevInputEl = target.previousElementSibling as HTMLInputElement | null;

    if (prevInputEl?.value === "") {
      return prevInputEl.focus();
    }

    target.setSelectionRange(0, target.value.length);
  };

  return (
    // Fluid boxes rather than a fixed w-10: six 40px boxes plus five 8px gaps need 280px,
    // which overflows the auth card below 375px and by 56px on a 320px screen (ENG-2428).
    // Kept as a flex row of direct children because the focus handlers walk
    // nextElementSibling/previousElementSibling.
    <div ref={containerRef} className={cn("flex w-full justify-center gap-1.5 sm:gap-2", containerClassName)}>
      {valueItems.map((digit, idx) => (
        <Input
          key={idx}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{1}"
          maxLength={valueLength}
          aria-label={t("common.digit_number_of_total", { number: idx + 1, total: valueLength })}
          className={cn(
            "h-11 w-full max-w-12 min-w-0 rounded-md border-slate-300 px-0 text-center shadow-xs sm:h-10",
            inputBoxClassName
          )}
          value={digit}
          tabIndex={idx === tabbableIndex ? 0 : -1}
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- false leaves the attribute off
          aria-invalid={ariaInvalid || undefined}
          aria-describedby={ariaDescribedBy}
          onChange={(e) => inputOnChange(e, idx)}
          onPaste={inputOnPaste}
          onKeyDown={inputOnKeyDown}
          onFocus={inputOnFocus}
          disabled={disabled}
        />
      ))}
    </div>
  );
};
