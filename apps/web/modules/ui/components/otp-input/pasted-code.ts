/**
 * The code in text pasted into a one-time-code input, or `null` when the text holds no code of the input's
 * length. Separators are dropped, so a code copied as `123 456` or `123-456` fills the whole input instead of
 * being rejected for not being all digits (WCAG 3.3.8: a code can be pasted rather than retyped). Text with
 * more or fewer digits is not a code for this input and is left to the box's own change handling.
 */
export const getPastedCode = (text: string, valueLength: number): string | null => {
  const digits = text.replaceAll(/\D/g, "");
  return digits.length === valueLength ? digits : null;
};
