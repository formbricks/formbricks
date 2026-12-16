import { type RefObject, useEffect, useRef } from "react";

/**
 * The code a respondent typed into the boxes before React hydrated them, or `null` when there is none.
 * Nothing moves focus before hydration, so every digit lands in the box they clicked; the boxes are read
 * in order and only digits count, up to `valueLength`.
 */
export const getCodeTypedBeforeHydration = (boxValues: string[], valueLength: number): string | null => {
  const code = boxValues.join("").replaceAll(/\D/g, "").slice(0, valueLength);
  return code === "" ? null : code;
};

/**
 * Server-rendered code boxes take keystrokes before React hydrates them, and those never reach
 * `onChange`: the digits sit in the DOM while `value` stays empty, so a PIN gate shows them but never
 * checks them (ENG-8245). Once mounted, hand them to `onChange` and focus the box after them.
 *
 * Mount only, and only while `value` is still empty: after that every keystroke goes through the
 * boxes' own handlers.
 */
export const useCodeTypedBeforeHydration = (
  containerRef: RefObject<HTMLElement | null>,
  value: string,
  valueLength: number,
  onChange: (value: string) => void
): void => {
  const valueAtMountRef = useRef(value);
  const onChangeAtMountRef = useRef(onChange);

  useEffect(() => {
    if (valueAtMountRef.current !== "") return;
    const boxes = Array.from(containerRef.current?.querySelectorAll("input") ?? []);
    const code = getCodeTypedBeforeHydration(
      boxes.map((box) => box.value),
      valueLength
    );
    if (code === null) return;

    onChangeAtMountRef.current(code);
    // A frame later, once the digits are in their boxes: the boxes' focus handler sends focus back to
    // the first box that is still empty in the DOM.
    const nextBox = boxes[Math.min(code.length, valueLength - 1)];
    requestAnimationFrame(() => nextBox?.focus());
  }, [containerRef, valueLength]);
};
