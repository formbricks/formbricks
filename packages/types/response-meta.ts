import { z } from "zod";
import { ZResponseChoiceIds } from "./response-provenance";

export { type TResponseCoordinates, normalizeCoordinates, normalizeCountryCode } from "./response-location";

/**
 * The browser-runtime context the survey renderer snapshots once, at display time, and attaches to
 * every write of the response (ENG-1841). Kept as its own schema because three shapes need exactly
 * this set of keys and must not drift: the stored `ZResponseMeta`, the ingest input
 * `ZResponseInput.meta`, and the renderer-to-queue `ZResponseUpdate.meta`.
 *
 * Every key is optional, and deliberately so on two counts. Responses collected before this shipped
 * carry none of them and must keep validating — there is no migration and nothing to backfill, since
 * the values only ever existed in a browser that has long since closed. And a live capture is
 * best-effort per key: a runtime without `Intl` or `screen` omits that key rather than storing a
 * placeholder, so "absent" always reads as "we could not observe this", never as an empty string.
 *
 * Both link and app surveys render through the same component, so all of these are captured for
 * both. Their *meaning* differs: on a link survey they describe the Formbricks-hosted survey page
 * and how the respondent arrived at it; on an app survey they describe the host page the survey was
 * triggered on.
 */
export const ZAutoCapturedResponseMeta = z.object({
  /** `location.pathname` — the query-free page identity analytics usually groups on. */
  pagePath: z.string().optional(),
  /** `document.referrer`. Empty when there is no referrer, which we omit rather than store as "". */
  pageReferrer: z.string().optional(),
  utmSource: z.string().optional(),
  utmMedium: z.string().optional(),
  utmCampaign: z.string().optional(),
  utmTerm: z.string().optional(),
  utmContent: z.string().optional(),
  /** Physical screen, in CSS pixels (`screen.width`/`screen.height`). */
  screenWidth: z.number().optional(),
  screenHeight: z.number().optional(),
  /** Visible viewport, in CSS pixels (`window.innerWidth`/`innerHeight`). Frozen at display. */
  viewportWidth: z.number().optional(),
  viewportHeight: z.number().optional(),
  /** IANA zone from `Intl.DateTimeFormat().resolvedOptions().timeZone`, e.g. `Europe/Berlin`. */
  timezone: z.string().optional(),
  /**
   * The device's configured locale from `navigator.language`, e.g. `de-AT`. Not validated as a BCP-47
   * tag: what the runtime reports is the finding, and rejecting an unusual tag would store nothing
   * rather than something imperfect.
   */
  locale: z.string().optional(),
  /*
   * The visit so far, from the web SDK's visit store (ENG-3926): app surveys on websites only, so
   * link surveys and mobile apps never carry them. A visit is one browser tab.
   */
  visitPagesViewed: z.number().optional(),
  visitUniquePagesViewed: z.number().optional(),
  /** Seconds spent on the site's own pages in this visit; time on other sites is left out. */
  visitTimeOnSite: z.number().optional(),
  /** `document.referrer` of the visit's first page. */
  visitEntryReferrer: z.string().optional(),
  /** The pages taken in order, as paths joined by `VISIT_URLS_SEPARATOR` from `./visit` (last 50, first kept). */
  visitUrls: z.string().optional(),
});

export type TAutoCapturedResponseMeta = z.infer<typeof ZAutoCapturedResponseMeta>;

export const ZResponseMeta = ZAutoCapturedResponseMeta.extend({
  /** Collected option identity, stored alongside the unchanged answer values. */
  choiceIds: ZResponseChoiceIds.optional(),
  source: z.string().optional(),
  url: z.string().optional(),
  userAgent: z
    .object({
      browser: z.string().optional(),
      os: z.string().optional(),
      device: z.string().optional(),
    })
    .optional(),
  country: z.string().optional(),
  /**
   * Where the respondent is, in decimal degrees: a pair the host set (`?latitude=` and `?longitude=`
   * on a link survey, or both in `setEmbeddedData`), else the CDN's estimate from the IP address
   * (see `resolveResponseLocation`). Roughly city-level, never GPS. Always both or neither.
   */
  // Anything but a number is dropped rather than refusing the response; the routes re-check the pair.
  latitude: z.number().optional().catch(undefined),
  longitude: z.number().optional().catch(undefined),
  action: z.string().optional(),
  ipAddress: z.string().optional(),
  /**
   * The creative that opened the survey. A client asks with the id; the ingest routes
   * keep it only after checking the creative is in the workspace and opens this survey, and stamp the
   * name themselves — a client-sent name never reaches the database. The name is the one the creative
   * had when the response was created, so a later rename leaves stored responses as they were.
   */
  // Anything but text is dropped rather than refusing the response (the routes check the id anyway).
  openedByCreativeId: z.string().optional().catch(undefined),
  openedByCreativeName: z.string().optional(),
});

export type TResponseMeta = z.infer<typeof ZResponseMeta>;

// Collected identity is accepted only through the bounded client input, never arbitrary metadata.
export const ZResponseMetaInput = ZResponseMeta.omit({ choiceIds: true });

/**
 * The client-supplied half of `meta`, narrowed to exactly the auto-captured keys.
 *
 * Both client ingest routes rebuild `meta` from scratch rather than passing the caller's object
 * through, because these endpoints are public and anything not explicitly re-listed must not reach
 * the database. That whitelist is hand-written in the route, which is how a field could be added to
 * the schema, captured by the SDK, accepted by the parser — and then silently dropped one line
 * before the write. Deriving this part of it from the schema instead means the auto-captured list
 * cannot fall behind the shape it is supposed to mirror.
 *
 * Only the keys a browser can honestly observe live here. `country`, `userAgent` and `ipAddress`
 * stay out: the routes derive those from the request itself. `country` and the `latitude`/`longitude`
 * pair are the ones a client may also set (see {@link normalizeCountryCode} and
 * {@link normalizeCoordinates}), and the routes handle those explicitly.
 */
export const pickAutoCapturedResponseMeta = (meta: TResponseMeta | undefined): TAutoCapturedResponseMeta =>
  ZAutoCapturedResponseMeta.parse(meta ?? {});
