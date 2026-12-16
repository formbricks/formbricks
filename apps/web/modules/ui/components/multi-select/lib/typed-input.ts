import { hasChipSeparator, splitChipInput } from "@/modules/ui/components/tags-combobox/lib/chips";

/**
 * How typed text in a creatable `MultiSelect` with `splitOnSeparators` becomes values (ENG-7248): a comma,
 * semicolon or line break ends a value, and what follows the last one is still being typed. Kept out of
 * the component so it is unit-tested; the component only adds `commit` as chips and keeps `rest`.
 */
export const splitTypedInput = (text: string): { commit: string[]; rest: string } => {
  if (!hasChipSeparator(text)) return { commit: [], rest: text };
  const parts = text.split(/[,;\n\r\t]/);
  const rest = parts.pop() ?? "";
  return { commit: splitChipInput(parts.join(",")), rest: rest.trimStart() };
};

/**
 * Pasted text with a separator becomes values at once, together with the typed text around it; `null`
 * when the paste holds no separator and should go into the input as text. The paste replaces the input's
 * selection (`selectionStart`–`selectionEnd`, the caret at the end by default), as a native paste would.
 */
export const splitPastedInput = (
  typed: string,
  pasted: string,
  selectionStart: number = typed.length,
  selectionEnd: number = selectionStart
): string[] | null =>
  hasChipSeparator(pasted)
    ? splitChipInput(`${typed.slice(0, selectionStart)}${pasted}${typed.slice(selectionEnd)}`)
    : null;

/** The "Add …" entry for typed text; it never reaches `onChange` as such, only the text does. */
export type TCreateOption = { value: string; isCreate: true };

/** Offer the typed text as a value unless it is already chosen or matches a suggestion. */
export const getCreateCandidate = (
  inputValue: string,
  selected: readonly { value: string }[],
  selectableOptions: readonly { label: string }[]
): TCreateOption | null => {
  const text = inputValue.trim();
  if (text === "") return null;
  const needle = text.toLowerCase();
  const taken = [...selected.map((s) => s.value), ...selectableOptions.map((o) => o.label)];
  if (taken.some((existing) => existing.toLowerCase() === needle)) return null;
  return { value: text, isCreate: true };
};
