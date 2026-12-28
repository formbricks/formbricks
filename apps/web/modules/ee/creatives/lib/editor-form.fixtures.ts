import { zCreativeResource } from "@formbricks/api-v3-schemas";
import type { TBannerForm, TCreativeEditorForm, TCreativeResource } from "./editor-form";

/** The resources the editor form's tests load: one of each type, as a GET could return them. */

// Fixtures go through the contract's own schema, so they are resources a GET could return.
export const parseEditable = (value: unknown): TCreativeResource => zCreativeResource.parse(value);

/** The banner form's content, for tests that edit it. */
export const bannerContent = (form: TCreativeEditorForm): TBannerForm => {
  if (form.content.type !== "banner") throw new Error("Not a banner form");
  return form.content;
};
export const base = {
  id: "clcreative00000000000001",
  workspaceId: "clworkspace0000000000001",
  name: "Site feedback",
  status: "draft",
  displayStatus: "draft",
  displayStatusReason: null,
  createdAt: "2026-10-16T08:00:00.000Z",
  updatedAt: "2026-10-16T08:00:00.000Z",
  publishedAt: null,
  archivedAt: null,
  creator: { name: "Dana" },
  defaultLanguage: "en-US",
  languages: [
    { code: "en-US", default: true, enabled: true },
    { code: "de-DE", default: false, enabled: true },
  ],
  autoSelectLanguage: true,
  distribution: { showOn: "pageView", triggers: [], conditions: null, displayPercentage: null },
  schedule: { startAt: null, endAt: null },
  warnings: [],
};

export const feedbackButton = parseEditable({
  ...base,
  type: "feedbackButton",
  content: { label: { "en-US": "Feedback", "de-DE": "Feedback geben" }, icon: "messageSquare" },
  styling: {
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
    },
  },
  destination: {
    type: "survey",
    surveyId: "clsurvey0000000000000001",
    surveyName: "Site survey",
    opensAs: "popup",
  },
});

export const banner = parseEditable({
  ...base,
  name: "Maintenance",
  type: "banner",
  content: {
    message: {
      "en-US": [{ text: "Down tonight. " }, { text: "Details", href: "/maintenance", underline: true }],
      "de-DE": [{ text: "Heute Nacht offline." }],
    },
    button: { label: { "en-US": "Learn more", "de-DE": "Mehr" } },
    dismissible: true,
    accessibleName: null,
  },
  styling: {
    position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
    },
  },
  destination: { type: "link", url: "https://example.com/status", opensAs: "newTab" },
});
