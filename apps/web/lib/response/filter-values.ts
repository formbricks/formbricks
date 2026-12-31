import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import {
  type TEmbeddedValueResponse,
  type TReservedFieldCatalogEntry,
  getComputedEmbeddedFields,
  getIngestedEmbeddedFields,
  projectReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { escapeLikePattern } from "@/lib/utils/like-pattern";
import { displayEmbeddedValue } from "@/modules/embedded-data/lib/value-display";
import { getReservedFilterValueEntries } from "./utils";

/**
 * The observed values of ONE response filter property, read when a person opens that property
 * (ENG-6706). It replaces the read that returned every property's values at once (ENG-3755), which for
 * properties that differ per response (an IP address, a referrer, a contact email) was close to one row
 * per response.
 *
 * Each read is bounded in SQL: one property's key, `limit + 1` distinct values (the extra row says
 * whether there are more), narrowed by a case-insensitive search. Postgres still reads that key from
 * every response of the survey; what reaches Node never exceeds the limit.
 *
 * Only the properties a person picks from a list of seen values come here: contact attributes, and the
 * string-typed hidden fields, variables and reserved (meta) fields. Fixed lists (status, tags, quotas,
 * choices, true/false fields) are built client-side, and number and date fields take a typed value.
 */

/** The values a list offers when the caller asks for no particular number. */
export const DEFAULT_FILTER_VALUES_LIMIT = 50;
/** The most values one read returns. A longer list is no easier to pick from than a search. */
export const MAX_FILTER_VALUES_LIMIT = 100;
/** The longest search: well past any value worth typing, short enough that `ILIKE` stays cheap. */
export const MAX_FILTER_VALUES_SEARCH_LENGTH = 200;
/**
 * Longest property id: `<kind>.<key>`, where a key is an attribute key or a field's storage key (each at
 * most 255 characters), with room for the kind.
 */
export const MAX_FILTER_VALUES_PROPERTY_LENGTH = 300;

/** The jsonb under which a property's values live on a response. */
type TValueSource =
  | { column: "contactAttributes" | "data" | "variables"; key: string }
  | { column: "meta"; path: readonly string[] };

/** A property the filter lists seen values for, resolved against one survey. */
export type TFilterValueProperty = Readonly<{
  /** The table filter's property id: `attribute.<key>`, `hiddenField.<key>`, `variable.<key>` or `meta.<name>`. */
  id: string;
  source: TValueSource;
  /** Which jsonb scalar types count as a value of the property. */
  types: readonly ("string" | "number" | "boolean")[];
  /** A stored value (its canonical JSON text, parsed) as the filter shows it, or `null` to skip it. */
  display: (value: unknown) => string | null;
  /** Reserved fields whose value is a URL: the query string and fragment are cut before the value is read. */
  cutUrlQuery?: boolean;
}>;

export type TFilterValuesPage = { values: string[]; hasMore: boolean };

/**
 * Where a reserved filter entry reads its value under `meta`, for the entries whose path is not
 * `meta.<name>`. The catalog's accessors are code, so the database cannot follow them; this map says
 * the same thing as data, and a guard test checks it against every accessor.
 */
const RESERVED_META_PATH_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  browser: ["userAgent", "browser"],
  os: ["userAgent", "os"],
  deviceType: ["userAgent", "device"],
};

export const getReservedMetaPath = (name: string): readonly string[] =>
  RESERVED_META_PATH_OVERRIDES[name] ?? [name];

/** A response holding only `meta`, for projecting one reserved entry. Every other field is inert. */
const metaOnlyResponse = (surveyId: string, meta: Record<string, unknown>): TEmbeddedValueResponse => ({
  id: "",
  surveyId,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  finished: false,
  language: null,
  data: {},
  variables: {},
  ttc: {},
  meta,
});

/** `{ a: { b: value } }` for the path `["a", "b"]`. */
const nestAtPath = (path: readonly string[], value: unknown): Record<string, unknown> =>
  path.reduceRight<Record<string, unknown>>((inner, key) => ({ [key]: inner }), value as never);

/**
 * A reserved entry's value as the filter shows it: through the catalog's own projection, so coercion and
 * `redactQuery` (no query string or fragment from `url`, `pageReferrer`, `visitEntryReferrer`) keep one
 * definition.
 */
const displayReservedValue =
  (surveyId: string, entry: TReservedFieldCatalogEntry) =>
  (value: unknown): string | null => {
    const projected = projectReservedValues(
      [entry],
      metaOnlyResponse(surveyId, nestAtPath(getReservedMetaPath(entry.name), value))
    )[entry.name];
    return typeof projected === "string" ? projected : null;
  };

const SCALAR_TYPES = ["string", "number", "boolean"] as const;

const splitPropertyId = (propertyId: string): [string, string] | null => {
  const dot = propertyId.indexOf(".");
  if (dot <= 0 || dot === propertyId.length - 1) return null;
  return [propertyId.slice(0, dot), propertyId.slice(dot + 1)];
};

/**
 * The property a filter property id names on this survey, or `null` when the survey lists no seen values
 * for it: an unknown kind, a field the survey does not declare, or one that is not text.
 *
 * Contact attributes are not declared by the survey: any key may be asked for, and a key no response
 * holds lists nothing.
 */
export const resolveFilterValueProperty = (
  survey: TSurvey,
  propertyId: string
): TFilterValueProperty | null => {
  const parts = splitPropertyId(propertyId);
  if (!parts) return null;
  const [kind, name] = parts;

  switch (kind) {
    case "attribute":
      // Attributes are stored as text; a stored number or boolean shows as its text, as before.
      return {
        id: propertyId,
        source: { column: "contactAttributes", key: name },
        types: SCALAR_TYPES,
        display: (value) => displayEmbeddedValue(value),
      };
    case "hiddenField": {
      const field = getIngestedEmbeddedFields(survey).find(({ link }) => link.storageKey === name);
      if (field?.field.dataType !== "string") return null;
      // A field whose type changed to text can still hold numbers stored before: they show as text.
      return {
        id: propertyId,
        source: { column: "data", key: name },
        types: SCALAR_TYPES,
        display: (value) => displayEmbeddedValue(value),
      };
    }
    case "variable": {
      const field = getComputedEmbeddedFields(survey).find(({ link }) => link.storageKey === name);
      if (field?.field.dataType !== "string") return null;
      return {
        id: propertyId,
        source: { column: "variables", key: name },
        types: ["string"],
        display: (value) => (typeof value === "string" ? value : null),
      };
    }
    case "meta": {
      const entry = getReservedFilterValueEntries(survey).find((candidate) => candidate.name === name);
      if (!entry) return null;
      return {
        id: propertyId,
        source: { column: "meta", path: getReservedMetaPath(entry.name) },
        types: SCALAR_TYPES,
        display: displayReservedValue(survey.id, entry),
        cutUrlQuery: entry.privacy === "redactQuery",
      };
    }
    default:
      return null;
  }
};

const COLUMNS = {
  contactAttributes: Prisma.raw(`r."contactAttributes"`),
  data: Prisma.raw("r.data"),
  variables: Prisma.raw("r.variables"),
  meta: Prisma.raw("r.meta"),
} as const;

/** The jsonb a property's value sits at, parameterized: keys and paths are never spliced into the SQL. */
const jsonbAt = (source: TValueSource): Prisma.Sql =>
  source.column === "meta"
    ? Prisma.sql`(${COLUMNS.meta} #> ${[...source.path]}::text[])`
    : Prisma.sql`(${COLUMNS[source.column]} -> ${source.key}::text)`;

/**
 * Distinct values of one property, as their canonical jsonb text, ordered by their
 * text so a page is the same on every open.
 *
 * A URL-valued reserved field is cut at the first `?` or `#` here, and loses any `user:password@` (after the
 * leading blanks a URL parser drops too), so per-response query strings (a single-use token, a tracking id)
 * collapse before they cost a row, and a search never matches inside what the shown value hides. For http(s),
 * ws(s) and ftp, which the display parses as URLs, the cut reads them as a URL parser does: any run of `/` or
 * `\` after the colon, none included (`https:user:pw@a.test` is host `a.test`), and credentials that end at the
 * first `/` or `\` (`https://a.test\@b.test/` is host `a.test`). Other schemes have no `\` separator, so
 * theirs end at the first `/`. Tabs and newlines inside the scheme, which a parser also drops, are not
 * handled. The projection still redacts what comes back; it also normalizes (`https://x.test` shows as
 * `https://x.test/`), which a search does not see.
 */
const queryDistinctValues = (
  surveyId: string,
  property: TFilterValueProperty,
  search: string,
  take: number
): Promise<{ value: string }[]> => {
  const json = jsonbAt(property.source);
  const text = property.cutUrlQuery
    ? Prisma.sql`regexp_replace(substring(${json} #>> '{}' from '^[^?#]*'), '^[[:space:][:cntrl:]]*(?:((?:https?|wss?|ftp):[/\\\\]*)[^/\\\\]*@|(?!(?:https?|wss?|ftp):)([a-z][a-z0-9+.-]*://)[^/]*@)', '\\1\\2', 'i')`
    : Prisma.sql`(${json} #>> '{}')`;
  // The cut keeps only text; a URL field holding a number or boolean is not a URL and shows as itself.
  const value = property.cutUrlQuery
    ? Prisma.sql`CASE WHEN jsonb_typeof(${json}) = 'string' THEN to_jsonb(${text})::text ELSE ${json}::text END`
    : Prisma.sql`${json}::text`;
  const pattern = `%${escapeLikePattern(search)}%`;
  const searchClause = search ? Prisma.sql`AND ${text} ILIKE ${pattern} ESCAPE '\\'` : Prisma.empty;

  return prisma.$queryRaw<{ value: string }[]>`
    SELECT d."value"
    FROM (
      SELECT DISTINCT ${value} AS "value", ${text} AS "sortText"
      FROM "Response" r
      WHERE r."surveyId" = ${surveyId}
        AND jsonb_typeof(${json}) = ANY(${[...property.types]}::text[])
        AND ${text} <> ''
        ${searchClause}
    ) AS d
    ORDER BY d."sortText", d."value"
    LIMIT ${take}::int
  `;
};

/**
 * One page of a property's seen values: at most `limit`, first by text, matching `search` when given.
 * `hasMore` says the search matched more than the page holds, so the list can ask for a narrower one.
 *
 * Two stored values can show as one (`"5"` and `5`, or two URLs that differ only past the cut), so a page
 * can hold fewer than `limit` values while `hasMore` is set.
 *
 * The caller authorizes the survey; the query is scoped to its id.
 */
export const getResponseFilterValues = async (
  surveyId: string,
  property: TFilterValueProperty,
  { search = "", limit = DEFAULT_FILTER_VALUES_LIMIT }: { search?: string; limit?: number } = {}
): Promise<TFilterValuesPage> => {
  const rows = await queryDistinctValues(surveyId, property, search.trim(), limit + 1);
  const hasMore = rows.length > limit;
  const values = new Set<string>();
  for (const { value } of rows.slice(0, limit)) {
    const shown = property.display(JSON.parse(value));
    if (shown) values.add(shown);
  }
  return { values: [...values], hasMore };
};

/**
 * The contact attribute keys the survey's responses hold: the attribute properties the filter offers.
 * Keys come from the workspace's attribute definitions, so the list is short; a key whose every value
 * is a jsonb `null` offers nothing to filter by and is left out.
 */
export const getResponseContactAttributeKeys = async (surveyId: string): Promise<string[]> => {
  const rows = await prisma.$queryRaw<{ key: string }[]>`
    SELECT DISTINCT a.key AS "key"
    FROM "Response" r
    CROSS JOIN LATERAL jsonb_each(
      CASE WHEN jsonb_typeof(r."contactAttributes") = 'object' THEN r."contactAttributes" ELSE '{}'::jsonb END
    ) AS a
    WHERE r."surveyId" = ${surveyId}
      AND jsonb_typeof(a.value) <> 'null'
    ORDER BY 1
  `;
  return rows.map(({ key }) => key);
};
