// @vitest-environment happy-dom
import { useContext, useLayoutEffect } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";

type OnClose = NonNullable<SurveyContainerProps["onClose"]>;

// What the survey tree sees: the portal container its dropdowns would mount in.
const seen = vi.hoisted(() => ({
  portalContainer: undefined as HTMLElement | null | undefined,
  onClose: undefined as OnClose | undefined,
  customCssOwner: undefined as number | null | undefined,
  unmounts: 0,
}));

vi.mock("@formbricks/survey-ui", async () => {
  const { createContext } = await import("preact");
  return { SurveyPortalContainerContext: createContext<HTMLElement | null>(null) };
});
vi.mock("@/components/general/render-survey", async () => {
  const { SurveyPortalContainerContext } = await import("@formbricks/survey-ui");
  const { CustomCssOwnerContext } = await import("@/lib/custom-css");
  return {
    RenderSurvey: (props: { onClose?: OnClose }) => {
      seen.portalContainer = useContext(SurveyPortalContainerContext as never);
      seen.customCssOwner = useContext(CustomCssOwnerContext);
      seen.onClose = props.onClose;
      useLayoutEffect(
        () => () => {
          seen.unmounts += 1;
        },
        []
      );
      return null;
    },
  };
});
vi.mock("@/components/i18n/provider", () => ({
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/lib/styles", () => ({
  addStylesToDom: vi.fn<typeof import("@/lib/styles").addStylesToDom>(),
  addCustomThemeToDom: vi.fn<typeof addCustomThemeToDom>(),
  setStyleNonce: vi.fn<typeof setStyleNonce>(),
  getStyleNonce: () => undefined,
}));
// The real module behind spies: the close tests below need the style element it really inserts.
vi.mock("@/lib/custom-css", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/custom-css")>();
  return {
    ...actual,
    applyCustomCss: vi.fn<typeof applyCustomCss>(actual.applyCustomCss),
    syncCustomCssNonce: vi.fn<typeof syncCustomCssNonce>(),
  };
});
vi.mock("@/lib/i18n.config", () => ({
  setLocaleBaseUrl: vi.fn<typeof import("@/lib/i18n.config").setLocaleBaseUrl>(),
}));
vi.mock("@/lib/i18n-utils", () => ({ getI18nLanguage: () => "en" }));
vi.mock("@/lib/appearance", () => ({
  setAppearance: vi.fn<typeof import("@/lib/appearance").setAppearance>(),
}));

const { renderSurvey, setNonce, unmountSurvey } = await import("./index");
const { applyCustomCss, releaseCustomCss, syncCustomCssNonce } = await import("@/lib/custom-css");
const { setStyleNonce, addCustomThemeToDom } = await import("@/lib/styles");

const COMPILED: TRendererCustomCss = {
  workspace: { light: "@layer fb-workspace { #fbjs { color: red !important } }" },
  survey: { light: "@layer fb-survey { #fbjs { color: blue !important } }" },
};

const renderInline = (overrides: Partial<SurveyContainerProps> = {}) =>
  renderSurvey({
    mode: "inline",
    containerId: "survey-container",
    languageCode: "default",
    styling: {},
    isBrandingEnabled: false,
    survey: { id: "survey-1", type: "link", languages: [] },
    ...overrides,
  } as unknown as SurveyContainerProps);

beforeEach(() => {
  vi.clearAllMocks();
  seen.portalContainer = undefined;
  seen.onClose = undefined;
  seen.customCssOwner = undefined;
  seen.unmounts = 0;
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("renderSurvey custom CSS", () => {
  test("applies exactly the explicit customCss prop", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';

    renderInline({ customCss: COMPILED });

    expect(applyCustomCss).toHaveBeenCalledWith(COMPILED);
  });

  test("never falls back to CSS carried on the survey or styling objects (old SDKs pass no prop)", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';

    renderInline({
      survey: { id: "survey-1", type: "app", languages: [], customCss: COMPILED.survey },
      styling: { customCss: COMPILED.workspace },
    } as unknown as Partial<SurveyContainerProps>);

    // Called — so stale CSS from an earlier survey is cleared — but with nothing to apply.
    expect(applyCustomCss).toHaveBeenCalledWith(undefined);
  });

  test("applies the survey's brandKitCustomCss in place of the workspace CSS the host passed", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';
    const kitCss = { light: "@layer fb-workspace { #fbjs { color: green !important } }" };

    renderInline({
      customCss: COMPILED,
      survey: { id: "survey-1", type: "app", languages: [], brandKitCustomCss: kitCss },
    } as unknown as Partial<SurveyContainerProps>);

    expect(applyCustomCss).toHaveBeenCalledWith({ workspace: kitCss, survey: COMPILED.survey });
  });

  test("themes the survey with its resolvedStyling instead of the styling the host passed", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';
    const resolvedStyling = { brandColor: { light: "#00ff00" } };

    renderInline({
      survey: { id: "survey-1", type: "app", languages: [], resolvedStyling },
    } as unknown as Partial<SurveyContainerProps>);

    expect(addCustomThemeToDom).toHaveBeenCalledWith(expect.objectContaining({ styling: resolvedStyling }));
  });

  test("the host's late CSP nonce reaches the custom CSS elements too", () => {
    setNonce("late-nonce");

    expect(setStyleNonce).toHaveBeenCalledWith("late-nonce");
    expect(syncCustomCssNonce).toHaveBeenCalled();
  });

  test("the host's CSP nonce reaches the scroll lock survey-ui's menus inject", async () => {
    const { getNonce } = await import("get-nonce");

    setNonce("menu-nonce");

    expect(getNonce()).toBe("menu-nonce");
  });
});

describe("renderSurvey custom CSS teardown", () => {
  const getCustomStyle = () => document.getElementById("formbricks__custom-css");
  const renderModal = (onClose: OnClose | undefined, customCss: TRendererCustomCss = COMPILED) => {
    renderSurvey({
      mode: "modal",
      languageCode: "default",
      styling: {},
      isBrandingEnabled: false,
      survey: { id: "survey-1", type: "app", languages: [] },
      customCss,
      onClose,
    } as unknown as SurveyContainerProps);
    return seen.onClose;
  };

  test("closing removes the CSS the survey applied, then tells the host", () => {
    const hostOnClose = vi.fn<OnClose>(() => {
      // The host learns about the close only once the stylesheet is gone.
      expect(getCustomStyle()).toBeNull();
    });
    const onClose = renderModal(hostOnClose);
    expect(getCustomStyle()?.textContent).toContain("fb-survey");

    onClose?.();

    expect(hostOnClose).toHaveBeenCalledTimes(1);
    expect(getCustomStyle()).toBeNull();
  });

  test("a survey closing after a newer one rendered leaves the newer one's CSS in place", () => {
    const closeOlder = renderModal(vi.fn<OnClose>());
    const closeNewer = renderModal(vi.fn<OnClose>(), {
      survey: { light: "@layer fb-survey{#fbjs{color:green}}" },
    });

    expect(closeOlder).toBeTypeOf("function");
    closeOlder!();
    expect(getCustomStyle()?.textContent).toContain("green");

    closeNewer?.();
    expect(getCustomStyle()).toBeNull();
  });

  test("each survey tree owns the generation of the render that mounted it, not a later one's", () => {
    renderModal(vi.fn<OnClose>());
    const olderOwner = seen.customCssOwner;
    renderModal(vi.fn<OnClose>(), {
      survey: { light: "@layer fb-survey{#fbjs{color:green}}" },
    });
    const newerOwner = seen.customCssOwner;

    // The container reads its owner from this context, so its own later re-renders (appearance,
    // state) keep the older generation, and its teardown cannot remove the newer survey's CSS.
    expect(typeof olderOwner).toBe("number");
    expect(newerOwner).toBe((olderOwner as number) + 1);
    releaseCustomCss(olderOwner as number);
    expect(getCustomStyle()?.textContent).toContain("green");
  });

  test("closing a modal app survey without a host onClose still removes its CSS", () => {
    const onClose = renderModal(undefined);
    expect(getCustomStyle()?.textContent).toContain("fb-survey");

    expect(onClose).toBeTypeOf("function");
    onClose!();

    expect(getCustomStyle()).toBeNull();
  });

  test("a survey without a host onClose closing after a newer one leaves the newer one's CSS", () => {
    const closeOlder = renderModal(undefined);
    renderModal(undefined, { survey: { light: "@layer fb-survey{#fbjs{color:green}}" } });

    expect(closeOlder).toBeTypeOf("function");
    closeOlder!();

    expect(getCustomStyle()?.textContent).toContain("green");
  });

  test("exposes removeCustomCss for hosts that tear a survey down without closing it", () => {
    renderModal(vi.fn<OnClose>());
    expect(getCustomStyle()).not.toBeNull();

    expect(window.formbricksSurveys?.removeCustomCss).toBeTypeOf("function");
    window.formbricksSurveys?.removeCustomCss?.();

    expect(getCustomStyle()).toBeNull();
  });
});

describe("renderSurvey inline onClose", () => {
  test("an inline app survey tells the host it closed (the editor preview reopens on it)", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';
    const hostOnClose = vi.fn<OnClose>();

    renderInline({
      survey: { id: "survey-1", type: "app", languages: [] },
      onClose: hostOnClose,
    } as unknown as Partial<SurveyContainerProps>);
    seen.onClose?.();

    expect(hostOnClose).toHaveBeenCalledTimes(1);
  });

  test("closing an inline app survey without a host onClose removes its CSS", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';

    renderInline({
      survey: { id: "survey-1", type: "app", languages: [] },
      customCss: COMPILED,
    } as unknown as Partial<SurveyContainerProps>);
    expect(document.getElementById("formbricks__custom-css")).not.toBeNull();

    expect(seen.onClose).toBeTypeOf("function");
    seen.onClose!();

    expect(document.getElementById("formbricks__custom-css")).toBeNull();
  });

  test("an inline link survey still gets no onClose", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';

    renderInline({ onClose: vi.fn<OnClose>() });

    expect(seen.onClose).toBeUndefined();
  });

  test("a modal link survey without a host onClose still gets none", () => {
    renderInline({ mode: "modal", containerId: undefined, customCss: COMPILED });

    expect(seen.onClose).toBeUndefined();
  });
});

describe("renderSurvey dropdown portal container", () => {
  test("a dashboard preview mounts dropdowns in its contained boundary", () => {
    document.body.innerHTML =
      '<div data-fb-preview-boundary id="boundary"><div><div id="survey-container"></div></div></div>';

    renderInline({ isPreviewMode: true });

    expect(seen.portalContainer).toBe(document.getElementById("boundary"));
  });

  test("respondent surfaces keep mounting dropdowns in <body>", () => {
    // Even inside a marked box, a non-preview render (a real link survey) does not opt in.
    document.body.innerHTML = '<div data-fb-preview-boundary><div id="survey-container"></div></div>';
    renderInline({ isPreviewMode: false });
    expect(seen.portalContainer).toBeNull();

    // And a preview render with no boundary around it (e.g. the link page's ?preview=true) neither.
    document.body.innerHTML = '<div id="survey-container"></div>';
    renderInline({ isPreviewMode: true });
    expect(seen.portalContainer).toBeNull();
  });
});

describe("unmountSurvey", () => {
  test("unmounts an inline survey's tree, so its effects clean up before the host drops the container", () => {
    document.body.innerHTML = '<div id="survey-container"></div>';
    renderInline();
    expect(seen.unmounts).toBe(0);

    unmountSurvey(document.getElementById("survey-container") as HTMLElement);

    expect(seen.unmounts).toBe(1);
    // Hosts that load the bundle reach it through the global.
    expect((window.formbricksSurveys as Record<string, unknown> | undefined)?.unmountSurvey).toBe(
      unmountSurvey
    );
  });
});
