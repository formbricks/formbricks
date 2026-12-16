// Input types whose `value` is not what the user typed.
const NOT_TYPED_INTO = new Set(["checkbox", "radio", "file"]);

/**
 * Sends `onChange` the text a user typed into the server-rendered field before React hydrated it.
 * React fires no change event for that text, so a controlled field's owner (a react-hook-form field)
 * never sees it. The field then either drops it on its next render or, when the React Compiler skips that
 * render, shows text the form does not hold. The change is replayed as a real input event, so the owner
 * gets the same event as from a keystroke.
 */
export const replayValueTypedBeforeHydration = (
  input: HTMLInputElement,
  value: string | number | readonly string[] | undefined
) => {
  // An uncontrolled field (no `value`) keeps what was typed on its own.
  if ((typeof value !== "string" && typeof value !== "number") || NOT_TYPED_INTO.has(input.type)) return;
  const typed = input.value;
  if (typed === String(value)) return;
  // React compares the field against the last value it saw, which the instance setter records. Record the
  // rendered value, then write the typed one past React through the prototype setter, so the input event
  // reads as a change.
  input.value = String(value);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, typed);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
