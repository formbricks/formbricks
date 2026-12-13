import { Config } from "@/lib/common/config";
import type { TAttributes } from "@/types/config";

/**
 * The attributes worth sending for `userId` (ENG-7954): those whose value differs from the last
 * successful send. A key already queued is kept whatever its value, so a later value equal to the last
 * send still replaces a different one waiting in the queue.
 */
export const getChangedAttributes = (
  userId: string,
  attributes: TAttributes,
  queued: TAttributes | undefined
): TAttributes => {
  const record = Config.getInstance().get().sentAttributes;
  if (record?.userId !== userId) return attributes;

  const changed: TAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if ((queued && key in queued) || !Object.is(record.attributes[key], value)) changed[key] = value;
  }
  return changed;
};

/** Records `attributes` as sent for `userId`, after the backend accepted them. */
export const recordSentAttributes = (userId: string, attributes: TAttributes): void => {
  const config = Config.getInstance();
  const current = config.get();
  const previous = current.sentAttributes?.userId === userId ? current.sentAttributes.attributes : {};

  config.update({
    ...current,
    sentAttributes: { userId, attributes: { ...previous, ...attributes } },
  });
};
