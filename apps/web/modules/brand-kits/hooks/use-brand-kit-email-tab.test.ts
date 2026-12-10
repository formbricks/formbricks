/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH, type TBrandKitEmail } from "../email-style";
import type { TBrandKitEmailPreview } from "../lib/api-client";
import { useBrandKitEmailTab } from "./use-brand-kit-email-tab";

const mocks = vi.hoisted(() => ({ preview: vi.fn(), toastError: vi.fn() }));

// The server render is the preview hook's business; here only what the tab does with its answers.
vi.mock("./use-brand-kit-email-preview", () => ({ useBrandKitEmailPreview: mocks.preview }));
vi.mock("react-hot-toast", () => ({ default: { error: mocks.toastError } }));
vi.mock("react-i18next", () => {
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});

const EMAIL: TBrandKitEmail = {
  logo: null,
  brand: null,
  brandText: null,
  cardBackground: null,
  cardText: null,
  canvasBackground: null,
  canvasText: null,
  footer: null,
  font: null,
  styleSurveyEmails: null,
};
const RENDERED: TBrandKitEmailPreview = {
  subject: "Thanks for your feedback",
  html: "<p>Thanks</p>",
  inherited: {
    brand: "#0f766e",
    brandText: "#ffffff",
    cardBackground: "#ffffff",
    cardText: "#0f172a",
    canvasBackground: "#e2e8f0",
    canvasText: "#334155",
  },
};

const renderTab = (show = vi.fn()) =>
  renderHook(() =>
    useBrandKitEmailTab({
      organizationId: "clorg11111111111111111111",
      brandKitId: "clkit11111111111111111111",
      initialEmail: EMAIL,
      styling: { allowStyleOverwrite: true },
      logo: null,
      isShown: true,
      show,
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useBrandKitEmailTab", () => {
  test("a failed render keeps the last rendered subject and the colors unset fields follow", () => {
    mocks.preview.mockReturnValue({ data: RENDERED, isError: false });
    const { result, rerender } = renderTab();
    expect(result.current.rendered).toBe(RENDERED);

    // The next draft's render fails: the query has no data for it.
    mocks.preview.mockReturnValue({ data: undefined, isError: true });
    rerender();

    expect(result.current.rendered?.subject).toBe(RENDERED.subject);
    expect(result.current.rendered?.inherited).toEqual(RENDERED.inherited);
  });

  test("a footer over its limit blocks the save, shows the footer and names it", () => {
    mocks.preview.mockReturnValue({ data: undefined, isError: false });
    const show = vi.fn();
    const { result } = renderTab(show);

    act(() => {
      result.current.setPanelOpen("footer", false);
      result.current.setFooterLength(BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH);
    });
    expect(result.current.blocksSave()).toBe(false);

    act(() => result.current.setFooterLength(BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH + 1));
    let blocked = false;
    act(() => {
      blocked = result.current.blocksSave();
    });

    expect(blocked).toBe(true);
    expect(show).toHaveBeenCalled();
    expect(result.current.openPanels.has("footer")).toBe(true);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "workspace.settings.brand_kits.editor.email_footer_too_long"
    );
  });
});
