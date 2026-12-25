import { z } from "zod";
import { ZId } from "@formbricks/types/common";

export const ZDistributionResponseSharesParams = z.object({ surveyId: ZId }).strict();

export const ZDistributionStatsParams = z.object({ surveyId: ZId, distributionId: ZId }).strict();

/** A calendar day as `yyyy-MM-dd`, one that exists (no February 30th). */
const ZStatsDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Use the yyyy-MM-dd format" })
  .refine(
    (day) => {
      const parsed = new Date(`${day}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
    },
    { error: "Not a calendar day" }
  );

/** `?from=&to=`: inclusive UTC days, at most a year apart; both default as `resolveStatsRange` says. */
export const ZDistributionStatsQuery = z
  .object({ from: ZStatsDay.optional(), to: ZStatsDay.optional() })
  .strict();
