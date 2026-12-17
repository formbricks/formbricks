import { z } from "zod";

/**
 * The most rows a capped response count walks before answering "at least this many".
 *
 * `Response` is the largest table in the schema, and an exact `count(*)` over it costs work in proportion
 * to every matching row. A capped count stops at this many, so its cost stays flat however large the
 * scope grows. Every API that reports a capped response count uses this one value (v3's list and
 * `/count`, v2's list), so no two of them disagree about where exactness stops. At the cap the value is
 * exactly this number and means "at least": a scope with precisely this many matches reports `gte`.
 */
export const RESPONSE_COUNT_CAP = 10_000;

/** {@link RESPONSE_COUNT_CAP} as API documentation spells it ("10,000"). */
export const RESPONSE_COUNT_CAP_LABEL = RESPONSE_COUNT_CAP.toLocaleString("en-US");

/** Whether a capped count is exact (`eq`) or a lower bound because the cap was reached (`gte`). */
export const ZResponseCountRelation = z.enum(["eq", "gte"]);

export type TResponseCountRelation = z.infer<typeof ZResponseCountRelation>;

export type TResponseCount = { count: number; relation: TResponseCountRelation };

export const responseCountRelation = (count: number, cap: number): TResponseCountRelation =>
  count >= cap ? "gte" : "eq";
