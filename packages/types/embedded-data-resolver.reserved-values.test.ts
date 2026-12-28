import {
  SCORE_VARIABLE_ID,
  browserEntry,
  completedEntry,
  countryEntry,
  languageEntry,
  response,
  sparseResponse,
  startedAtEntry,
  totalTimeEntry,
} from "./__mocks__/embedded-data-resolver-fixtures";
import { describe, expect, test } from "vitest";
import {
  RESERVED_FIELD_CATALOG,
  type TReservedFieldCatalogEntry,
  projectReservedValues,
} from "./embedded-data-resolver";
import type { TResponseData, TResponseVariables } from "./responses";

const actionEntry: TReservedFieldCatalogEntry = {
  name: "action",
  dataType: "string",
  availability: "client",
  privacy: "keep",
  display: "none",
  capturedWhen: { kind: "always" },
  read: (r) => r.meta.action,
};

describe("projectReservedValues", () => {
  test("projects catalog entries into a name-keyed map, omitting absent values", () => {
    const projected = projectReservedValues(
      [browserEntry, totalTimeEntry, languageEntry, completedEntry, actionEntry],
      response
    );

    expect(projected).toStrictEqual({
      browser: "Chrome",
      total_time: 30_000,
      response_language: "de",
      // Booleans are stringified: the recall/logic maps have no boolean slot.
      completed: "true",
    });
    // meta.action was never captured, so the key must be absent — not null, not "".
    expect("action" in projected).toBe(false);
  });

  test("the projected map merges into the maps recall and logic already read", () => {
    const projected = projectReservedValues([browserEntry, totalTimeEntry], response);

    // Compile-time fit: assignable to both existing lookup-map types.
    const asVariables: TResponseVariables = projected;
    const asData: TResponseData = projected;

    // Runtime fit: a merged map serves reserved values through plain key lookup, the only access
    // pattern replaceRecallInfo / getLeftOperandValue use.
    const mergedVariables = { ...response.variables, ...asVariables };
    expect(mergedVariables.browser).toBe("Chrome");
    expect(mergedVariables[SCORE_VARIABLE_ID]).toBe(42);
    expect(asData.total_time).toBe(30_000);
  });

  test("projects an empty map when nothing was captured", () => {
    expect(projectReservedValues([countryEntry, totalTimeEntry], sparseResponse)).toStrictEqual({});
  });

  test("projects through the resolver's coercion — a Date-backed entry lands as its ISO string", () => {
    // The one entry kind where resolving differs from the raw read: a raw `Date` must never reach
    // the recall/logic maps.
    expect(projectReservedValues([startedAtEntry], response)).toStrictEqual({
      started_at: "2026-08-01T09:00:00.000Z",
    });
  });

  test("omits an entry whose raw value cannot be coerced to its dataType", () => {
    const miscastEntry: TReservedFieldCatalogEntry = {
      name: "total_time",
      dataType: "number",
      availability: "server",
      privacy: "keep",
      display: "none",
      capturedWhen: { kind: "always" },
      read: (r) => r.meta.source, // "web" — present, but not a number; projecting it would invent data
    };
    expect(projectReservedValues([miscastEntry], response)).toStrictEqual({});
  });

  test("keeps falsy-but-present values: false stringifies, empty string and zero stay in the map", () => {
    const emptySourceEntry: TReservedFieldCatalogEntry = {
      name: "empty_source",
      dataType: "string",
      availability: "client",
      privacy: "keep",
      display: "none",
      capturedWhen: { kind: "always" },
      read: () => "",
    };
    const zeroTimeEntry: TReservedFieldCatalogEntry = {
      name: "zero_time",
      dataType: "number",
      availability: "server",
      privacy: "keep",
      display: "none",
      capturedWhen: { kind: "always" },
      read: () => 0,
    };

    // sparseResponse has finished: false — a value, not a gap, exactly like "" and 0.
    expect(
      projectReservedValues([completedEntry, emptySourceEntry, zeroTimeEntry], sparseResponse)
    ).toStrictEqual({
      completed: "false",
      empty_source: "",
      zero_time: 0,
    });
  });

  test("a throwing accessor is skipped without aborting the rest of the catalog", () => {
    const hostnameEntry: TReservedFieldCatalogEntry = {
      name: "hostname",
      dataType: "string",
      availability: "client",
      privacy: "redactQuery",
      display: "none",
      capturedWhen: { kind: "always" },
      read: (r) => new URL(r.meta.url ?? "").hostname,
    };

    // meta emptied: the hostname accessor throws on `new URL("")`, and the entries after it must
    // still be evaluated.
    expect(projectReservedValues([hostnameEntry, languageEntry], { ...response, meta: {} })).toStrictEqual({
      response_language: "de",
    });
  });
});

describe("RESERVED_FIELD_CATALOG", () => {
  test("declares exactly the Tier-1 entries, with their dataType, availability, privacy, display and capture condition", () => {
    // The catalog is a product decision, so it is pinned as a table rather than probed field by
    // field: adding, removing or reclassifying an entry has to be a deliberate edit here too.
    // `status` is absent on purpose — `Response` has no status column and `finished` already carries
    // the complete/partial distinction.
    //
    // `display` (ENG-2540) is in the table for that reason: a new entry cannot reach the response
    // card and the response table without someone deciding how prominent it is.
    //
    // `capturedWhen` is here for the same reason: it is what the settings page tells an author about
    // an empty column, so reclassifying a field's condition is a product edit, not a refactor.
    expect(
      RESERVED_FIELD_CATALOG.map(({ name, dataType, availability, privacy, display, capturedWhen }) => ({
        name,
        dataType,
        availability,
        privacy,
        display,
        capturedWhen,
      }))
    ).toStrictEqual([
      {
        name: "source",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "primary",
        capturedWhen: { kind: "urlParam", param: "source" },
      },
      {
        name: "url",
        dataType: "string",
        availability: "client",
        privacy: "redactQuery",
        display: "primary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "country",
        dataType: "string",
        availability: "server",
        privacy: "drop",
        display: "primary",
        capturedWhen: { kind: "hostOrCdnCountry" },
      },
      {
        name: "latitude",
        dataType: "number",
        availability: "server",
        privacy: "drop",
        display: "secondary",
        capturedWhen: { kind: "hostOrCdnLocation" },
      },
      {
        name: "longitude",
        dataType: "number",
        availability: "server",
        privacy: "drop",
        display: "secondary",
        capturedWhen: { kind: "hostOrCdnLocation" },
      },
      {
        name: "action",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "primary",
        capturedWhen: { kind: "appSurvey" },
      },
      {
        name: "browser",
        dataType: "string",
        availability: "server",
        privacy: "drop",
        display: "primary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "os",
        dataType: "string",
        availability: "server",
        privacy: "drop",
        display: "primary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "deviceType",
        dataType: "string",
        availability: "server",
        privacy: "drop",
        display: "primary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "ipAddress",
        dataType: "string",
        availability: "server",
        privacy: "drop",
        display: "secondary",
        capturedWhen: { kind: "ipCapture" },
      },
      {
        name: "finished",
        dataType: "boolean",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      {
        name: "language",
        dataType: "string",
        availability: "both",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      {
        name: "responseId",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      {
        name: "surveyId",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      {
        name: "durationSeconds",
        dataType: "number",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "finishedResponse" },
      },
      {
        name: "startedAt",
        dataType: "date",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      {
        name: "finishedAt",
        dataType: "date",
        availability: "server",
        privacy: "keep",
        display: "none",
        capturedWhen: { kind: "always" },
      },
      // Browser-runtime context (ENG-1841). All `client`: the renderer captures them itself, so a
      // mid-survey picker may offer them. `pageReferrer` is `redactQuery` because a URL's query
      // string is where an identifier hides; the rest carry nothing identifying on their own. There
      // is no `pageUrl` - it read the same `location.href` as `url`, so the two were identical.
      {
        name: "pagePath",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "pageReferrer",
        dataType: "string",
        availability: "client",
        privacy: "redactQuery",
        display: "secondary",
        capturedWhen: { kind: "referrer" },
      },
      {
        name: "utmSource",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "urlParam", param: "utm_source" },
      },
      {
        name: "utmMedium",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "urlParam", param: "utm_medium" },
      },
      {
        name: "utmCampaign",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "urlParam", param: "utm_campaign" },
      },
      {
        name: "utmTerm",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "urlParam", param: "utm_term" },
      },
      {
        name: "utmContent",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "urlParam", param: "utm_content" },
      },
      {
        name: "screenWidth",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "screenHeight",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "viewportWidth",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "viewportHeight",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "timezone",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "locale",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "always" },
      },
      {
        name: "visitPagesViewed",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "websiteVisit" },
      },
      {
        name: "visitUniquePagesViewed",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "websiteVisit" },
      },
      {
        name: "visitTimeOnSite",
        dataType: "number",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "websiteVisit" },
      },
      {
        name: "visitEntryReferrer",
        dataType: "string",
        availability: "client",
        privacy: "redactQuery",
        display: "secondary",
        capturedWhen: { kind: "websiteVisit" },
      },
      {
        name: "visitUrls",
        dataType: "string",
        availability: "client",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "websiteVisit" },
      },
      // Opened by creative (ENG-4001). `server`: the ingest routes check the creative and
      // stamp both, so no mid-survey picker offers them. `keep`: a creative's id and name are the
      // workspace's own copy, nothing the respondent disclosed.
      {
        name: "openedByCreativeId",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "creative" },
      },
      {
        name: "openedByCreativeName",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "creative" },
      },
      {
        name: "inviteId",
        dataType: "string",
        availability: "server",
        privacy: "keep",
        display: "secondary",
        capturedWhen: { kind: "surveyInvite" },
      },
    ]);
  });
});
