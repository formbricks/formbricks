import type { TFunction } from "i18next";
import {
  AirplayIcon,
  ArrowUpFromDotIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FilesIcon,
  FingerprintIcon,
  FlagIcon,
  GlobeIcon,
  HourglassIcon,
  LanguagesIcon,
  LayersIcon,
  LayoutTemplateIcon,
  LogInIcon,
  type LucideIcon,
  MapPinIcon,
  MegaphoneIcon,
  MonitorIcon,
  MousePointerClickIcon,
  RouteIcon,
  ShieldIcon,
  SmartphoneIcon,
  TicketIcon,
  TimerIcon,
  UserIcon,
} from "lucide-react";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import { formatFieldNameToTitleCase } from "@formbricks/types/safe-identifier";
import { formatTimeAmount } from "@/lib/utils/datetime";
import { DATA_TYPE_ICONS } from "@/modules/ui/components/data-type-badge/lib/data-types";

/**
 * The human-readable label for a reserved field (ENG-2540).
 *
 * **This is the one label for an auto-captured field, everywhere it is named.** It started out
 * serving the response table and the response card; ENG-1853 pointed the recall picker and the logic
 * operand pickers at it too, which is why it now lives under `modules/embedded-data` rather than
 * under `modules/analysis` — a reserved field is auto-captured Embedded Data, and the workspace
 * Embedded Data settings page reads the same list. Before that move the pickers derived their own
 * labels through `formatFieldNameToTitleCase` and rendered `Url`, `Os` and `Action` beside a
 * response table that said `URL`, `OS` and `Action` for the same field.
 *
 * **Every field either surface displays today has its own key, and so does the one filter-only
 * entry.** All twenty-six `display !== "none"` catalog entries are listed below, plus
 * `durationSeconds`, which no column shows but the response filter offers (ENG-1848), and
 * `language`, which no column shows but the mid-survey pickers offer. So `Page Path`,
 * `UTM Source` and `Duration (seconds)` are translated in every locale rather than rendered as
 * English derived from the catalog name — which is what the repo's i18n rule asks for, and what
 * shipping them derived would have quietly broken.
 *
 * `formatFieldNameToTitleCase` — the helper the pickers used to label with — stays as the
 * `default` arm, deliberately, as a **last resort rather than the rule**: ENG-1858's next batch of
 * catalog entries still surfaces on every surface with no edit here, reading in English until
 * someone adds its key. So a catalog addition is still free, just not yet localized; that is the
 * trade the ticket's "adding a catalog entry surfaces it in both places with no further change"
 * criterion buys, and it is the reason this is not a lookup keyed off a required per-entry field.
 *
 * A table of literal `t("…")` **calls** rather than of key strings: `pnpm i18n` scans for literal
 * `t()` arguments to find unused keys, so a `{ action: "common.action" }` map would make every
 * `workspace.surveys.responses.*` key below read as dead and get deleted from every other locale.
 * Keeping the call keeps the key alive, and one entry per line reads as the catalog it is — where
 * the `case … return …` pairs this replaced were fifty lines whose shape SonarCloud matched against
 * the equally long translation switch in `modules/ee/contacts/segments/lib/utils.ts`.
 */
const RESERVED_FIELD_LABELS: Record<string, (t: TFunction) => string> = {
  // The seven `primary` fields, all of which predate the catalog and keep their shipped copy.
  action: (t) => t("common.action"),
  browser: (t) => t("workspace.surveys.responses.browser"),
  country: (t) => t("workspace.surveys.responses.country"),
  // The catalog spells this `deviceType`; both surfaces have always shown `Device`.
  deviceType: (t) => t("workspace.surveys.responses.device"),
  os: (t) => t("workspace.surveys.responses.os"),
  source: (t) => t("workspace.surveys.responses.source"),
  url: (t) => t("common.url"),
  // The `secondary` fields. `ipAddress` is the only one with copy older than ENG-1841.
  ipAddress: (t) => t("workspace.surveys.responses.ip_address"),
  // Where the respondent is, from the host or the CDN, beside `country`.
  latitude: (t) => t("workspace.surveys.responses.latitude"),
  longitude: (t) => t("workspace.surveys.responses.longitude"),
  locale: (t) => t("workspace.surveys.responses.locale"),
  pagePath: (t) => t("workspace.surveys.responses.page_path"),
  pageReferrer: (t) => t("workspace.surveys.responses.page_referrer"),
  screenHeight: (t) => t("workspace.surveys.responses.screen_height"),
  screenWidth: (t) => t("workspace.surveys.responses.screen_width"),
  timezone: (t) => t("workspace.surveys.responses.timezone"),
  utmCampaign: (t) => t("workspace.surveys.responses.utm_campaign"),
  utmContent: (t) => t("workspace.surveys.responses.utm_content"),
  utmMedium: (t) => t("workspace.surveys.responses.utm_medium"),
  utmSource: (t) => t("workspace.surveys.responses.utm_source"),
  utmTerm: (t) => t("workspace.surveys.responses.utm_term"),
  viewportHeight: (t) => t("workspace.surveys.responses.viewport_height"),
  viewportWidth: (t) => t("workspace.surveys.responses.viewport_width"),
  // The visit, from the web SDK (ENG-3926).
  visitEntryReferrer: (t) => t("workspace.surveys.responses.visit_entry_referrer"),
  visitPagesViewed: (t) => t("workspace.surveys.responses.visit_pages_viewed"),
  visitTimeOnSite: (t) => t("workspace.surveys.responses.visit_time_on_site"),
  visitUniquePagesViewed: (t) => t("workspace.surveys.responses.visit_unique_pages_viewed"),
  visitUrls: (t) => t("workspace.surveys.responses.visit_urls"),
  // Opened by creative (ENG-4001): the name is what an author reads; the id is for joins and exports.
  openedByCreativeName: (t) => t("workspace.surveys.responses.opened_by_creative"),
  openedByCreativeId: (t) => t("workspace.surveys.responses.opened_by_creative_id"),
  // The survey invite the response came from (ADR 0079).
  inviteId: (t) => t("workspace.surveys.responses.invite_id"),
  // The two `display: "none"` entries a picker offers but no column ever shows: `durationSeconds`
  // to the response filter (ENG-1848/ENG-2894), and `language` — the only `availability: "both"`
  // entry — to the mid-survey recall and logic pickers (ENG-1853). Both reuse a key that already
  // exists rather than adding copy for a word already translated in every locale.
  durationSeconds: (t) => t("workspace.surveys.responses.duration_seconds"),
  language: (t) => t("common.language"),
  // The response's identity and timing, which no column shows as a field but the workflow @ picker's
  // Survey info lists (ADR 0089), with the two values only Workflows read. The ending recall picker
  // offers Response ID too (ENG-6864).
  responseId: (t) => t("common.response_id"),
  surveyId: (t) => t("common.survey_id"),
  startedAt: (t) => t("workspace.surveys.responses.started_at"),
  finishedAt: (t) => t("workspace.surveys.responses.finished_at"),
  contactId: (t) => t("workspace.surveys.responses.contact_id"),
  responseLink: (t) => t("workspace.surveys.responses.response_link"),
};

export const getReservedFieldLabel = (name: string, t: TFunction): string =>
  RESERVED_FIELD_LABELS[name]?.(t) ?? formatFieldNameToTitleCase(name);

/** Bind the editor locale here so the shared recall parser keeps editor translations out of link surveys. */
export const createReservedFieldLabeler = (t: TFunction) => (name: string) => getReservedFieldLabel(name, t);

/**
 * A reserved value as the response card and table show it. Time on site is stored as bare seconds,
 * which reads like a count, so it gets its unit in the viewer's locale. Exports keep the raw number.
 */
export const formatReservedFieldValue = (name: string, value: string, locale: string): string => {
  if (name !== "visitTimeOnSite" || value.trim() === "" || !Number.isFinite(Number(value))) return value;
  return formatTimeAmount(Number(value), "second", locale);
};
/**
 * Column and row icons, by catalog entry name. Deliberately sparse — the UTM family shares one icon
 * so a row of five reads as one group — and deliberately complete for every entry a surface can
 * reach: the two readers disagree about a miss, so a gap here is not a neutral choice.
 *
 * The response table and the response filter read this map raw and render no icon for a miss
 * (`responses/lib/utils.ts`, `ElementsComboBox.tsx`), while the pickers go through
 * {@link getReservedFieldIcon} and take its fallback. So an entry left out does not render "without
 * one" in the pickers — it borrows the fallback, which is `browser`'s and `url`'s globe. Every
 * entry a recall picker can offer (`listEndingReservedEntries`, the widest set: the mid-survey
 * entries plus Response ID) therefore has its own icon here, and the fallback exists for the
 * catalog additions ENG-1858 will bring rather than as the rule.
 */
export const RESERVED_FIELD_ICONS: Record<string, LucideIcon> = {
  action: MousePointerClickIcon,
  browser: GlobeIcon,
  country: FlagIcon,
  deviceType: SmartphoneIcon,
  // Not displayed by the table (display: "none") but offered by the response filter (ENG-1848).
  durationSeconds: TimerIcon,
  ipAddress: ShieldIcon,
  latitude: MapPinIcon,
  longitude: MapPinIcon,
  // The survey language the respondent is answering in, beside `locale`, the device's own setting.
  language: FlagIcon,
  locale: LanguagesIcon,
  // The Creatives navigation icon, so the pair reads as "a creative" in the table and the filter.
  openedByCreativeId: LayoutTemplateIcon,
  openedByCreativeName: LayoutTemplateIcon,
  // The Create invite step's icon, so an invite reads the same in the editor, the table and the filter.
  inviteId: TicketIcon,
  os: AirplayIcon,
  pagePath: FileTextIcon,
  pageReferrer: ArrowUpFromDotIcon,
  screenHeight: MonitorIcon,
  screenWidth: MonitorIcon,
  source: ArrowUpFromDotIcon,
  timezone: ClockIcon,
  url: GlobeIcon,
  utmCampaign: MegaphoneIcon,
  utmContent: MegaphoneIcon,
  utmMedium: MegaphoneIcon,
  utmSource: MegaphoneIcon,
  utmTerm: MegaphoneIcon,
  viewportHeight: MonitorIcon,
  viewportWidth: MonitorIcon,
  visitEntryReferrer: LogInIcon,
  visitPagesViewed: FilesIcon,
  visitTimeOnSite: HourglassIcon,
  visitUniquePagesViewed: LayersIcon,
  visitUrls: RouteIcon,
  // Offered on endings by the recall picker (ENG-6864) and listed by the workflow @ picker's Survey info.
  responseId: FingerprintIcon,
  // Listed by the workflow @ picker's Survey info only (ADR 0089).
  surveyId: FileTextIcon,
  startedAt: ClockIcon,
  finishedAt: ClockIcon,
  contactId: UserIcon,
  responseLink: ExternalLinkIcon,
};

/**
 * Which icon a **declared** Embedded Data field gets, by the kind of value it holds (ENG-1853).
 *
 * The group merge retired the icon's old job: with a Variables group and a Hidden Fields group,
 * `FileType2Icon` versus `EyeOffIcon` said which group the row was in, which the heading above it
 * said already. In one group the distinction worth drawing is what the value *is* — which is also
 * what decides the operators the next dropdown will offer, and whether the recall token will render
 * a date or a word.
 *
 * **The glyphs are the contact-attributes set**, re-exported from the shared data-type module rather
 * than chosen again here: the two surfaces drew a different icon for the same four kinds, so a
 * `number` read as one thing in Attributes and another in Embedded Data (ENG-1860). Auto-captured
 * fields keep their own map ({@link RESERVED_FIELD_ICONS}), keyed by name, because there a `string`
 * is sometimes a country and sometimes a browser and the icon is worth more than the type would be.
 */
export const EMBEDDED_FIELD_ICON_BY_DATA_TYPE: Record<TEmbeddedDataType, LucideIcon> = DATA_TYPE_ICONS;

/** The icon an auto-captured field gets, falling back to the generic one for an entry with none. */
export const getReservedFieldIcon = (name: string): LucideIcon => RESERVED_FIELD_ICONS[name] ?? GlobeIcon;
