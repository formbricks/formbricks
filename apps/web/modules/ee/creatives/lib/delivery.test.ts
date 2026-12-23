import { describe, expect, test, vi } from "vitest";
import {
  type TDeliveredCreativeRow,
  getCreativesShowingNowWhere,
  getUpcomingCreativesWhere,
  toCreativePayloads,
} from "./delivery";
import { toStoredPopupContent } from "./popup";

/**
 * What reaches `data.creatives` in `/api/v1/client/{id}/environment` and `/api/v2/client/{id}/targeting`.
 * Every website script released so far draws any creative that is not a feedback button as a banner and
 * knows no Pop-up Destination (ADR 0108), so a Pop-up, and a creative that opens one, must never be there:
 * the query leaves them out, and the payload builder refuses them should a row get through.
 */

vi.mock("server-only", () => ({}));
vi.mock("./visitor-labels", () => ({
  getBannerLabels: vi.fn(() =>
    Promise.resolve({ "en-US": { siteNotice: "Site notice", dismiss: "Dismiss" } })
  ),
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

const NOW = new Date("2026-12-17T12:00:00.000Z");
const CONTEXT = { publicDomain: "https://app.formbricks.test", defaultKitStyling: null };

const EN = { default: true, enabled: true, language: { code: "en-US", alias: null } };

const row = (overrides: Partial<TDeliveredCreativeRow>): TDeliveredCreativeRow => ({
  id: "clcr0000000000000000000001",
  createdAt: NOW,
  type: "banner",
  content: {
    message: { "en-US": [{ text: "Maintenance tonight." }] },
    button: null,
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
  surveyId: null,
  linkUrl: null,
  popupId: null,
  showOn: "pageView",
  showConditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  autoSelectLanguage: null,
  survey: null,
  triggers: [],
  languages: [EN],
  ...overrides,
});

const publishedPopup = row({
  id: "clcr0000000000000000000002",
  type: "popup",
  content: toStoredPopupContent({
    accessibleName: null,
    sections: [
      {
        id: "s",
        background: { type: "none" },
        contentPosition: "middle",
        contentBackground: null,
        items: [{ id: "h", type: "headline", text: { "en-US": "Join our beta" } }],
      },
    ],
  }),
  styling: {
    width: 480,
    overlay: "dark",
    overlayColor: null,
    overlayOpacity: null,
    closeOnClickOutside: true,
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      padding: { desktop: null, phone: null },
    },
  },
});

const popupOpener = row({
  id: "clcr0000000000000000000003",
  content: {
    message: { "en-US": [{ text: "Join the beta" }] },
    button: { label: { "en-US": "Sign up" } },
    dismissible: true,
    accessibleName: null,
  },
  popupId: publishedPopup.id,
});

describe("data.creatives", () => {
  test("the query keeps only feedback buttons and banners that open no Pop-up", () => {
    for (const where of [getCreativesShowingNowWhere(NOW), getUpcomingCreativesWhere(NOW)]) {
      expect(where).toMatchObject({ type: { in: ["feedbackButton", "banner"] }, popupId: null });
    }
  });

  test("a published Pop-up, and a banner that opens one, are left out; a banner beside them is sent", async () => {
    const banner = row({});
    const payloads = await toCreativePayloads([publishedPopup, popupOpener, banner], CONTEXT);

    expect(payloads.map(({ id }) => id)).toEqual([banner.id]);
    expect(payloads[0].type).toBe("banner");
  });

  test("a Pop-up set to open only when a creative opens it is left out too", async () => {
    expect(await toCreativePayloads([{ ...publishedPopup, showOn: "creative" }], CONTEXT)).toEqual([]);
  });
});
