import { type Ref, type RefObject, useEffect, useEffectEvent, useImperativeHandle, useRef } from "react";

type TTypedField = HTMLInputElement | HTMLTextAreaElement;
type TFieldValue = string | number | readonly string[] | undefined;

/** What the browser shows for `value` in a field like this one: it trims emails, drops bad numbers, … */
const shownValue = (field: TTypedField, value: string | number) => {
  const probe = field.ownerDocument.createElement(field.tagName) as TTypedField;
  if (probe instanceof HTMLInputElement) probe.type = field.type;
  probe.value = String(value);
  return probe.value;
};

/**
 * Sends the field's owner the text a user typed into the server-rendered field before React hydrated it.
 * React fires no change event for that text, so a controlled field's owner (a react-hook-form field)
 * never sees it. The field then either drops it on its next render or, when the React Compiler skips that
 * render, shows text the form does not hold. The change is replayed as a real input event, so the owner
 * gets the same event as from a keystroke.
 */
export const replayValueTypedBeforeHydration = (field: TTypedField, value: TFieldValue) => {
  // An uncontrolled field (no `value`) keeps what was typed on its own; a file field holds no text.
  if (typeof value !== "string" && typeof value !== "number") return;
  if (field.disabled || field.readOnly || field.type === "file") return;
  const typed = field.value;
  // Nothing was typed in the common case; only then build a probe field to compare what the browser shows.
  if (typed === String(value) || typed === shownValue(field, value)) return;
  // React compares the field against the last value it saw, which the field's own `value` setter records.
  // Record the rendered value, then write the typed one past React through the prototype's setter, so
  // the input event reads as a change.
  field.value = String(value);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, typed);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

/**
 * The ref a server-rendered text field renders with. It exposes the element through `forwardedRef` and,
 * once mounted, replays text typed before hydration (see `replayValueTypedBeforeHydration`).
 */
export const useTypedValueReplay = <T extends TTypedField>(
  forwardedRef: Ref<T> | undefined,
  value: TFieldValue
): RefObject<T | null> => {
  const fieldRef = useRef<T>(null);
  useImperativeHandle(forwardedRef, () => fieldRef.current as T, []);
  const replayOnMount = useEffectEvent(() => {
    if (fieldRef.current) replayValueTypedBeforeHydration(fieldRef.current, value);
  });
  useEffect(() => replayOnMount(), []);
  return fieldRef;
};
