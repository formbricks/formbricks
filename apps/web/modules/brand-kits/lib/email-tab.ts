import type { TLogo } from "@formbricks/types/workspace";
import type { TBrandKitEmailLogo } from "../email-style";
import type { TBrandKitEditorLinkTab } from "./routes";

/** The kit editor's tabs: Survey (the survey style), Email (the email style), Settings. */
export type TBrandKitEditorTab = "style" | "email" | "settings";

export type TEmailPanelId = "logo" | "colors" | "footer";

/** The Email tab's panels, all open at first. */
export const INITIAL_OPEN_EMAIL_PANELS: ReadonlySet<TEmailPanelId> = new Set(["logo", "colors", "footer"]);

const LINK_TABS: Record<TBrandKitEditorLinkTab, TBrandKitEditorTab> = { email: "email" };

/** The tab the editor opens on: the one `?tab=` names (`brandKitEditorPath`), else the first. */
export const getInitialEditorTab = (tab: string | string[] | undefined): TBrandKitEditorTab =>
  typeof tab === "string" && Object.hasOwn(LINK_TABS, tab)
    ? LINK_TABS[tab as TBrandKitEditorLinkTab]
    : "style";

/**
 * The logo the Email tab's logo field shows: the kit's survey logo while the email follows it (none when the
 * survey style hides it), the email's own logo, or none. An email logo has no background color.
 */
export const getEmailLogoShown = (
  emailLogo: TBrandKitEmailLogo | null,
  surveyLogo: TLogo | null,
  isSurveyLogoHidden: boolean
): TLogo | null => {
  if (emailLogo?.type === "custom") return { url: emailLogo.url };
  if (emailLogo?.type === "none") return null;
  if (isSurveyLogoHidden || !surveyLogo?.url) return null;
  return { url: surveyLogo.url };
};

/** What a change in the logo field sets: an uploaded logo is the email's own, a removed one is none. */
export const toEmailLogo = (logo: TLogo | null): TBrandKitEmailLogo =>
  logo?.url ? { type: "custom", url: logo.url } : { type: "none" };

/** The footer HTML the editor wrote, or `null` (follow the survey style) once it has no visible text. */
export const toFooterDraft = (html: string): string | null => {
  const text = html
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll(/&nbsp;/gi, " ")
    .trim();
  return text === "" ? null : html;
};

/** What the survey-email switch sets: no choice while on (as a new kit has it), `false` while off. */
export const toStyleSurveyEmails = (checked: boolean): false | null => (checked ? null : false);
