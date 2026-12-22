// @vitest-environment happy-dom
import {
  cleanUpStylesTest,
  getBaseWorkspaceStyling,
  getCssVariables,
  setUpStylesTest,
} from "./__mocks__/styles-setup";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getScrollbarCss } from "@formbricks/types/scrollbar";
import { type TSurveyStyling } from "@formbricks/types/surveys/types";
import { addCustomThemeToDom, addStylesToDom, getStyleNonce, setStyleNonce } from "./styles";

describe("setStyleNonce and getStyleNonce", () => {
  beforeEach(() => {
    // Reset the DOM and nonce before each test
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    setStyleNonce(undefined);
  });

  test("should set and get the nonce value", () => {
    const nonce = "test-nonce-123";
    setStyleNonce(nonce);
    expect(getStyleNonce()).toBe(nonce);
  });

  test("should allow clearing the nonce with undefined", () => {
    setStyleNonce("initial-nonce");
    expect(getStyleNonce()).toBe("initial-nonce");
    setStyleNonce(undefined);
    expect(getStyleNonce()).toBeUndefined();
  });

  test("should update existing formbricks__css element with nonce", () => {
    // Create an existing style element
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css";
    document.head.appendChild(existingElement);

    const nonce = "test-nonce-456";
    setStyleNonce(nonce);

    expect(existingElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should update existing formbricks__css__custom element with nonce", () => {
    // Create an existing custom style element
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css__custom";
    document.head.appendChild(existingElement);

    const nonce = "test-nonce-789";
    setStyleNonce(nonce);

    expect(existingElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should not update nonce on existing elements when nonce is undefined", () => {
    // Create existing style elements
    const mainElement = document.createElement("style");
    mainElement.id = "formbricks__css";
    mainElement.setAttribute("nonce", "existing-nonce");
    document.head.appendChild(mainElement);

    const customElement = document.createElement("style");
    customElement.id = "formbricks__css__custom";
    customElement.setAttribute("nonce", "existing-nonce");
    document.head.appendChild(customElement);

    setStyleNonce(undefined);

    // Elements should retain their existing nonce (or be cleared if implementation removes it)
    // The current implementation doesn't remove nonce when undefined, so we check it's not changed
    expect(mainElement.getAttribute("nonce")).toBe("existing-nonce");
    expect(customElement.getAttribute("nonce")).toBe("existing-nonce");
  });

  test("should handle setting nonce when elements don't exist", () => {
    const nonce = "test-nonce-no-elements";
    setStyleNonce(nonce);
    expect(getStyleNonce()).toBe(nonce);
    // Should not throw and should store the nonce for future use
  });
});

describe("addStylesToDom", () => {
  beforeEach(() => {
    // Reset the DOM before each test
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    setStyleNonce(undefined);
  });

  afterEach(() => {
    const styleElement = document.getElementById("formbricks__css");
    if (styleElement) {
      styleElement.remove();
    }
    setStyleNonce(undefined);
  });

  test("should add a style element to the head with combined CSS", () => {
    addStylesToDom();
    const styleElement = document.getElementById("formbricks__css") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.tagName).toBe("STYLE");
    expect(document.head.contains(styleElement)).toBe(true);

    // The scrollbar Pop-ups share, for every box of the survey that scrolls.
    const scrollbarCss = getScrollbarCss("#fbjs *", "var(--fb-brand-color)");
    const expectedCss = `.preflight {}.global {}${scrollbarCss}.editor {}`;
    expect(styleElement.innerHTML).toBe(expectedCss);
  });

  test("should not add a new style element if one already exists", () => {
    addStylesToDom(); // First call
    const firstStyleElement = document.getElementById("formbricks__css");
    const initialInnerHTML = firstStyleElement?.innerHTML;

    addStylesToDom(); // Second call
    const secondStyleElement = document.getElementById("formbricks__css");
    const allStyleElements = document.querySelectorAll("#formbricks__css");

    expect(allStyleElements).toHaveLength(1);
    expect(secondStyleElement).toBe(firstStyleElement);
    expect(secondStyleElement?.innerHTML).toBe(initialInnerHTML);
  });

  test("should apply nonce to new style element when nonce is set", () => {
    const nonce = "test-nonce-styles";
    setStyleNonce(nonce);
    addStylesToDom();

    const styleElement = document.getElementById("formbricks__css") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should not apply nonce when nonce is not set", () => {
    addStylesToDom();
    const styleElement = document.getElementById("formbricks__css") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.getAttribute("nonce")).toBeNull();
  });

  test("should update nonce on existing style element if nonce is set after creation", () => {
    addStylesToDom(); // Create element without nonce
    const styleElement = document.getElementById("formbricks__css") as HTMLStyleElement;
    expect(styleElement.getAttribute("nonce")).toBeNull();

    const nonce = "test-nonce-update";
    setStyleNonce(nonce);
    addStylesToDom(); // Call again to trigger update logic

    expect(styleElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should not overwrite existing nonce when updating via addStylesToDom", () => {
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css";
    existingElement.setAttribute("nonce", "existing-nonce");
    document.head.appendChild(existingElement);

    // Don't call setStyleNonce - just verify addStylesToDom doesn't overwrite
    addStylesToDom(); // Should not overwrite since nonce already exists

    // The update logic in addStylesToDom only sets nonce if it doesn't exist
    expect(existingElement.getAttribute("nonce")).toBe("existing-nonce");
  });

  test("should overwrite existing nonce when setStyleNonce is called directly", () => {
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css";
    existingElement.setAttribute("nonce", "existing-nonce");
    document.head.appendChild(existingElement);

    const newNonce = "new-nonce";
    setStyleNonce(newNonce); // setStyleNonce always updates existing elements

    // setStyleNonce directly updates the nonce attribute
    expect(existingElement.getAttribute("nonce")).toBe(newNonce);
  });
});

describe("addCustomThemeToDom", () => {
  beforeEach(setUpStylesTest);

  afterEach(cleanUpStylesTest);

  test("should add a custom theme style element to the head", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.tagName).toBe("STYLE");
    expect(document.head.contains(styleElement)).toBe(true);
  });

  // ENG-3864: Page font lets the survey take the page's font instead of the survey font.
  test("renders in the page's font when told to, and in the survey font otherwise", () => {
    const pageFontRule =
      /:root #fbjs \*,\s*:root #fbjs ::before,\s*:root #fbjs ::after\s*\{\s*font-family: inherit/;
    const styling = getBaseWorkspaceStyling({ pageFont: true });

    addCustomThemeToDom({ styling, pageFont: true });
    expect(document.getElementById("formbricks__css__custom")?.innerHTML).toMatch(pageFontRule);

    // Never from the styling alone: a WebView or a link survey has no page font to take.
    addCustomThemeToDom({ styling });
    expect(document.getElementById("formbricks__css__custom")?.innerHTML).not.toMatch(pageFontRule);
  });

  test("should reuse existing custom theme style element", () => {
    const styling1 = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling: styling1 });
    const firstElement = document.getElementById("formbricks__css__custom");

    const styling2 = getBaseWorkspaceStyling({ brandColor: { light: "#00FF00" } });
    addCustomThemeToDom({ styling: styling2 });
    const secondElement = document.getElementById("formbricks__css__custom");
    const allElements = document.querySelectorAll("#formbricks__css__custom");

    expect(allElements).toHaveLength(1);
    expect(secondElement).toBe(firstElement);
  });

  test("should apply minimal styling with brandColor and default roundness", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#0000FF" } }); // A dark color, roundness will use default
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-brand-color"]).toBe("#0000FF");
    expect(variables["--fb-focus-color"]).toBe("#0000FF");
    expect(variables["--fb-brand-text-color"]).toBe("white"); // isLight('#0000FF') is false
    expect(variables["--fb-border-radius"]).toBe("8px"); // Default roundness
  });

  test("should apply brand-text-color as black for light brandColor", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FFFF00" } }); // A light color
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);
    expect(variables["--fb-brand-text-color"]).toBe("black"); // isLight('#FFFF00') is true
  });

  test("should default brand-text-color to white if brandColor is undefined", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: null }); // Explicitly null brandColor
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);
    expect(variables["--fb-brand-text-color"]).toBe("#ffffff");
  });

  test("should apply all survey styling properties", () => {
    const styling: TSurveyStyling = {
      brandColor: { light: "#112233" },
      elementHeadlineColor: { light: "#AABBCC" },
      elementDescriptionColor: { light: "#AABBCC" },
      inputTextColor: { light: "#334455" },
      inputBorderColor: { light: "#DDDDDD" },
      cardBackgroundColor: { light: "#EEEEEE" },
      cardBorderColor: { light: "#CCCCCC" },

      inputBgColor: { light: "#F0F0F0" },
      roundness: 12,
      hideProgressBar: false,
      background: { bg: "#ABCDEF", bgType: "color", brightness: 100 },
      highlightBorderColor: { light: "#990000" },
      overwriteThemeStyling: false,
    };
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-brand-color"]).toBe("#112233");
    expect(variables["--fb-focus-color"]).toBe("#112233");
    expect(variables["--fb-brand-text-color"]).toBe("white");
    expect(variables["--fb-heading-color"]).toBe("#AABBCC");
    expect(variables["--fb-subheading-color"]).toBe("#AABBCC");
    expect(variables["--fb-placeholder-color"]).toBeDefined(); // Relies on mixColor
    expect(variables["--fb-border-color"]).toBe("#DDDDDD");
    expect(variables["--fb-border-color-highlight"]).toBeDefined(); // Relies on mixColor
    expect(variables["--fb-survey-background-color"]).toBe("#EEEEEE");
    expect(variables["--fb-survey-border-color"]).toBe("#CCCCCC");
    expect(variables["--fb-border-radius"]).toBe("12px");
    expect(variables["--fb-input-background-color"]).toBe("#F0F0F0");
    expect(variables["--fb-signature-text-color"]).toBeDefined(); // Relies on mixColor & isLight
    expect(variables["--fb-branding-text-color"]).toBeDefined(); // Relies on mixColor & isLight
    expect(variables["--fb-input-background-color-selected"]).toBeDefined(); // Relies on mixColor

    // Check accent colors derived from brandColor when not explicitly set
    expect(variables["--fb-accent-background-color"]).toBeDefined();
    expect(variables["--fb-accent-background-color-selected"]).toBeDefined();

    // calendar-tile-color depends on isLight(brandColor)
    expect(variables["--fb-calendar-tile-color"]).toBeUndefined(); // isLight('#112233') is false, so this should be undefined
  });

  test("should generate calendar-tile-color for light brandColor", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#ffffff" } });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-calendar-tile-color"]).toBeDefined();
  });
});
