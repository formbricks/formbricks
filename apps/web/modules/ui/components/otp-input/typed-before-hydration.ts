/**
 * The code a respondent typed into the boxes before React hydrated them, or `null` when there is none.
 * Nothing moves focus before hydration, so every digit lands in the box they clicked; the boxes are read
 * in order and only digits count, up to `valueLength`.
 */
export const getCodeTypedBeforeHydration = (boxValues: string[], valueLength: number): string | null => {
  const code = boxValues.join("").replaceAll(/\D/g, "").slice(0, valueLength);
  return code === "" ? null : code;
};

type TCodeBox = Pick<HTMLInputElement, "value" | "focus">;

/**
 * Server-rendered code boxes take keystrokes before React hydrates them, and those never reach
 * `onChange`: the digits sit in the DOM while `value` stays empty, so a PIN gate shows them but never
 * checks them (ENG-8245). Called once on mount, this hands them to `onChange` and focuses the box after
 * them. It does nothing when the field already had a value at mount, since that value wins.
 *
 * `nextFrame` defers the focus until the digits are in their boxes: the boxes' focus handler sends
 * focus back to the first box that is still empty in the DOM.
 */
export const adoptCodeTypedBeforeHydration = ({
  boxes,
  value,
  valueLength,
  onChange,
  nextFrame,
}: {
  boxes: TCodeBox[];
  value: string;
  valueLength: number;
  onChange: (value: string) => void;
  nextFrame: (callback: () => void) => void;
}): void => {
  if (value !== "") return;
  const code = getCodeTypedBeforeHydration(
    boxes.map((box) => box.value),
    valueLength
  );
  if (code === null) return;

  onChange(code);
  const nextBox = boxes[Math.min(code.length, valueLength - 1)];
  nextFrame(() => nextBox?.focus());
};
