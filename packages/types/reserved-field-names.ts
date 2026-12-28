/**
 * Every reserved field name, lowercased — the blocklist a **newly authored** Embedded Data name is
 * refused for, because a field named `country` would be permanently shadowed by the reserved read of
 * the same name.
 *
 * **Why this is its own module, and a literal rather than a derivation.**
 *
 * It is a deliberate leaf: it imports nothing. The set is consumed by `ZEmbeddedData` in
 * embedded-data.ts, and deriving it from `RESERVED_FIELD_CATALOG` would make that schema module
 * depend on embedded-data-resolver.ts — which type-imports embedded-data.ts back, and whose own
 * imports reach surveys/validation.ts. Today those back-edges are type-only and erase at runtime, so
 * the cycle is latent rather than live; the first time anyone needs a *value* from embedded-data.ts
 * in the resolver it closes for real, and the failure mode is a half-initialized module during the
 * `z.object(...)` evaluation at import time — the kind of bug that shows up as an inexplicable
 * `undefined` in one bundler and not another. Keeping this a leaf makes that unreachable.
 *
 * It also cannot live in surveys/validation.ts next to `RESERVED_DECLARED_FIELD_NAMES`, for the same
 * reason from the other direction: embedded-data-resolver.ts imports `getTextContent` from there, so
 * importing the catalog back into it would close the cycle immediately.
 *
 * The cost is one duplicated list, and `embedded-data-resolver.reserved-catalog.test.ts` pays it down:
 * an anti-drift test asserts this set is exactly the catalog's names plus {@link WORKFLOW_RESPONSE_VALUE_NAMES},
 * lowercased, so an entry added to one and not the other fails the suite rather than shipping an
 * unguarded name.
 *
 * **This is not `RESERVED_DECLARED_FIELD_NAMES`, and must never be merged into it.** That set is also
 * the capture-refusal list read by `getHiddenFieldsFromSearchParams`
 * (apps/web/modules/survey/link/lib/hidden-fields.ts): a param whose key is in it is dropped instead
 * of stored. Adding `country` there would stop `?country=DE` from filling the hidden field of a
 * survey that legitimately declares `country` today — silently breaking live data collection for a
 * survey nobody changed. These names are refused at *authoring* time only; whatever an existing
 * survey already declares keeps working, and keeps winning inside that survey.
 */
/**
 * The two response values only Workflows read (ADR 0089): the response's contact's ID and a link that
 * opens the response in Formbricks. They are not catalog entries, because no table column, export or
 * filter shows them, but a Response completed run reads them as `response.<name>` beside the
 * catalog's, so a new survey field can't take their names either. Kept here, in this leaf, for the
 * same reason as the list below; the workflows module that reads them is keyed by this tuple.
 */
export const WORKFLOW_RESPONSE_VALUE_NAMES = ["contactId", "responseLink"] as const;
export type TWorkflowResponseValueName = (typeof WORKFLOW_RESPONSE_VALUE_NAMES)[number];

const WORKFLOW_RESPONSE_VALUE_NAMES_LOWERCASE: ReadonlySet<string> = new Set(
  WORKFLOW_RESPONSE_VALUE_NAMES.map((name) => name.toLowerCase())
);

/** Whether `name`, in any case, is one of the values workflows read from every response. */
export const isWorkflowResponseValueName = (name: string): boolean =>
  WORKFLOW_RESPONSE_VALUE_NAMES_LOWERCASE.has(name.toLowerCase());

export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set([
  "source",
  "url",
  "country",
  "latitude",
  "longitude",
  "action",
  "browser",
  "os",
  "devicetype",
  "ipaddress",
  "finished",
  "language",
  "responseid",
  "surveyid",
  "durationseconds",
  "startedat",
  "finishedat",
  // Browser-runtime context, auto-captured by the renderer and frozen at display (ENG-1841).
  "pagepath",
  "pagereferrer",
  "utmsource",
  "utmmedium",
  "utmcampaign",
  "utmterm",
  "utmcontent",
  "screenwidth",
  "screenheight",
  "viewportwidth",
  "viewportheight",
  "timezone",
  "locale",
  // The visit, recorded by the web SDK and frozen at display (ENG-3926).
  "visitpagesviewed",
  "visituniquepagesviewed",
  "visittimeonsite",
  "visitentryreferrer",
  "visiturls",
  // Opened by creative, stamped by the ingest routes (ENG-4001).
  "openedbycreativeid",
  "openedbycreativename",
  // The survey invite the response came from (ADR 0079).
  "inviteid",
  // Read only by Workflows, not catalog entries (ADR 0089).
  ...WORKFLOW_RESPONSE_VALUE_NAMES.map((name) => name.toLowerCase()),
]);
