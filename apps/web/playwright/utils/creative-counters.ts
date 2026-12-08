import { createClient } from "redis";
import { createCacheKey } from "@formbricks/cache";

/**
 * Reads a creative's raw Impression and Click counters straight from Redis (ENG-4000,
 * `modules/ee/creatives/lib/counters.ts`): the running totals the events endpoint increments, before
 * the minutely `creative-stats.flush` job copies them to Postgres. A journey that asserts these does not
 * wait up to a minute for the flush; the flush itself is covered by `stats-flush.integration.test.ts`.
 *
 * The hashes are never cleared by the flush (only the day's pending set is), so reading them is stable
 * whether or not a flush has run in between.
 */

export interface TCreativeCounterTotals {
  impressions: number;
  clicks: number;
}

const toUtcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** Sums `impressions:<x>` / `clicks:<x>` fields, optionally only those of one `<x>`. */
const sumFields = (hash: Record<string, string>, name?: string): TCreativeCounterTotals => {
  const totals = { impressions: 0, clicks: 0 };
  for (const [field, value] of Object.entries(hash)) {
    const separator = field.indexOf(":");
    if (separator < 0) continue;
    const kind = field.slice(0, separator);
    if (kind !== "impressions" && kind !== "clicks") continue;
    if (name !== undefined && field.slice(separator + 1) !== name) continue;
    totals[kind] += Number(value);
  }
  return totals;
};

const add = (a: TCreativeCounterTotals, b: TCreativeCounterTotals): TCreativeCounterTotals => ({
  impressions: a.impressions + b.impressions,
  clicks: a.clicks + b.clicks,
});

/**
 * The creative's totals for the UTC days in `days` (pass the day the events were sent and today, so a
 * run across midnight still sees them): over all device types, and for the counted `page` (host + path,
 * as `getCountedPage` in `@formbricks/creatives` writes it).
 */
export const readCreativeCounters = async (
  creativeId: string,
  page: string,
  days: Date[]
): Promise<{ devices: TCreativeCounterTotals; page: TCreativeCounterTotals }> => {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL is not set: the creative counters live in Redis");

  const client = createClient({ url });
  await client.connect();
  try {
    let devices = { impressions: 0, clicks: 0 };
    let pageTotals = { impressions: 0, clicks: 0 };
    for (const day of new Set(days.map(toUtcDay))) {
      const [deviceHash, pageHash] = await Promise.all([
        client.hGetAll(createCacheKey.creativeStats.devices(day, creativeId)),
        client.hGetAll(createCacheKey.creativeStats.pages(day, creativeId)),
      ]);
      devices = add(devices, sumFields(deviceHash));
      pageTotals = add(pageTotals, sumFields(pageHash, page));
    }
    return { devices, page: pageTotals };
  } finally {
    await client.quit();
  }
};
