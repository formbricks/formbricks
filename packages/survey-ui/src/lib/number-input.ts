/**
 * Whether a `beforeinput` event types a letter. A number input lets some letters through (Chrome takes the
 * "e" of "1e5", Firefox and Safari take any), then reports its value as empty, so the respondent is told to
 * fill out a field that visibly holds text. Pasted text is left to the browser, which cleans it up itself.
 */
export const isTypedLetter = ({ inputType, data }: Pick<InputEvent, "inputType" | "data">): boolean =>
  inputType === "insertText" && data !== null && /\p{L}/u.test(data);
