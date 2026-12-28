import { ISO_COUNTRY_CODES } from "./country-codes";

/**
 * Normalizes the country and coordinates a host sets on a response.
 *
 * Split from `./response-meta`, which re-exports everything here, so the survey renderer can
 * import it without bundling zod (ENG-7995). Keep it zod-free.
 */

/**
 * A country set from outside — a link survey's `?country=`, or `country` handed to `setEmbeddedData` or
 * `track({ hiddenFields })` — as an assigned ISO 3166-1 alpha-2 code, upper-cased. Anything else is
 * `undefined`, so the ingest routes fall back to the CDN header: a name like `Germany` would sit next to
 * the CDN's `DE` as a second value for the same country in every filter, chart and export, and an
 * unassigned code like `ZZ` would replace a real CDN value with one that is no country at all.
 */
export const normalizeCountryCode = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  return ISO_COUNTRY_CODES.has(code) ? code : undefined;
};

/** A coordinate pair in decimal degrees, as `normalizeCoordinates` keeps it. */
export interface TResponseCoordinates {
  latitude: number;
  longitude: number;
}

const toCoordinate = (value: unknown, limit: number): number | undefined => {
  let parsed: number | undefined;
  if (typeof value === "number") parsed = value;
  else if (typeof value === "string" && value.trim() !== "") parsed = Number(value);
  return parsed !== undefined && Number.isFinite(parsed) && Math.abs(parsed) <= limit ? parsed : undefined;
};

/**
 * A latitude and longitude set from outside, or read from a CDN header, as one pair of numbers in
 * decimal degrees: latitude within ±90, longitude within ±180, a number or a numeric string. The pair
 * is kept only when **both** halves are valid, so a response never carries a latitude from one source
 * and a longitude from another, and a half-set pair falls back to the CDN as a whole.
 */
export const normalizeCoordinates = (
  latitude: unknown,
  longitude: unknown
): TResponseCoordinates | undefined => {
  const lat = toCoordinate(latitude, 90);
  const lng = toCoordinate(longitude, 180);
  return lat === undefined || lng === undefined ? undefined : { latitude: lat, longitude: lng };
};
