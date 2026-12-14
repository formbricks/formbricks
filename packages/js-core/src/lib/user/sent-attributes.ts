import { Config } from "@/lib/common/config";
import type { TAttributes, TSentAttributes } from "@/types/config";

/**
 * The attributes worth sending for `userId` (ENG-7954): those whose value differs from `record`, the
 * last successful send. A key already queued is kept whatever its value, so a later value equal to the
 * last send still replaces a different one waiting in the queue.
 */
export const getChangedAttributes = (
  record: TSentAttributes | undefined,
  userId: string,
  attributes: TAttributes,
  queued: TAttributes = {}
): TAttributes => {
  if (record?.userId !== userId) return attributes;

  const changed: TAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    const unchanged = Object.hasOwn(record.attributes, key) && Object.is(record.attributes[key], value);
    if (Object.hasOwn(queued, key) || !unchanged) changed[key] = value;
  }
  return changed;
};

/**
 * Updates the record after a send of `attributes` for `userId`. Unless the backend `accepted` all of
 * them, the outcome per key is unknown (a response with errors does not say which it skipped, and a
 * failed send may have stored them anyway), so those keys leave the record and go out again next time.
 */
export const recordSentAttributes = (userId: string, attributes: TAttributes, accepted: boolean): void => {
  const config = Config.getInstance();
  const current = config.get();

  const kept = { ...(current.sentAttributes?.userId === userId ? current.sentAttributes.attributes : {}) };
  for (const key of Object.keys(attributes)) delete kept[key];

  config.update({
    ...current,
    sentAttributes: { userId, attributes: accepted ? { ...kept, ...attributes } : kept },
  });
};
