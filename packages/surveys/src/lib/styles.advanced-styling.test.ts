// @vitest-environment happy-dom
import { getBaseWorkspaceStyling, getCssVariables } from "./__mocks__/styles-setup";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type TSurveyStyling } from "@formbricks/types/surveys/types";
import { AA_CONTRAST_RATIO, getContrastRatio } from "./color";
import { addCustomThemeToDom, setStyleNonce } from "./styles";

describe("addCustomThemeToDom", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    setStyleNonce(undefined);
  });

  afterEach(() => {
    const styleElement = document.getElementById("formbricks__css__custom");
    if (styleElement) {
      styleElement.remove();
    }
    setStyleNonce(undefined);
  });

  test("should apply advanced styling properties", () => {
    const styling: TSurveyStyling = {
      ...getBaseWorkspaceStyling(),
      // Buttons
      buttonBgColor: { light: "#AA1122" },
      buttonTextColor: { light: "#BB2233" },
      buttonBorderRadius: 4,
      buttonHeight: "40",
      buttonFontSize: 16,
      buttonFontWeight: "bold",
      buttonPaddingX: 20,
      buttonPaddingY: 10,
      // Inputs
      inputTextColor: { light: "#334455" },
      inputBorderRadius: 4,
      inputHeight: 40,
      inputFontSize: 14,
      inputPaddingX: 12,
      inputPaddingY: 8,
      inputPlaceholderOpacity: 0.5,
      inputShadow: "0 1px 2px 0 rgba(0, 0, 0, 0.05)",
      // Options
      optionBgColor: { light: "#CC4455" },
      optionLabelColor: { light: "#DD5566" },
      optionBorderColor: { light: "#EE6677" },
      optionBorderRadius: 4,
      optionPaddingX: 12,
      optionPaddingY: 8,
      optionFontSize: 14,
      // Element Headline & Description
      elementHeadlineFontSize: 24,
      elementHeadlineFontWeight: "bold",
      elementHeadlineColor: { light: "#223344" },
      elementDescriptionFontSize: 16,
      elementDescriptionColor: { light: "#445566" },
      // Progress Bar
      progressTrackHeight: 4,
      progressTrackBgColor: { light: "#667788" },
      progressIndicatorBgColor: { light: "#778899" },
    };

    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    // Buttons
    expect(variables["--fb-button-bg-color"]).toBe("#AA1122");
    expect(variables["--fb-button-text-color"]).toBe("#BB2233");
    expect(variables["--fb-button-border-radius"]).toBe("4px");
    expect(variables["--fb-button-height"]).toBe("40px");
    expect(variables["--fb-button-font-size"]).toBe("16px");
    expect(variables["--fb-button-font-weight"]).toBe("bold");
    expect(variables["--fb-button-padding-x"]).toBe("20px");
    expect(variables["--fb-button-padding-y"]).toBe("10px");
    // Inputs
    expect(variables["--fb-input-text-color"]).toBe("#334455");
    expect(variables["--fb-input-border-radius"]).toBe("4px");
    expect(variables["--fb-input-height"]).toBe("40px");
    expect(variables["--fb-input-font-size"]).toBe("14px");
    expect(variables["--fb-input-padding-x"]).toBe("12px");
    expect(variables["--fb-input-padding-y"]).toBe("8px");
    expect(variables["--fb-input-placeholder-opacity"]).toBe("0.5");
    expect(variables["--fb-input-shadow"]).toBe("0 1px 2px 0 rgba(0, 0, 0, 0.05)");
    // Options
    expect(variables["--fb-option-bg-color"]).toBe("#CC4455");
    expect(variables["--fb-option-label-color"]).toBe("#DD5566");
    expect(variables["--fb-option-border-color"]).toBe("#EE6677");
    expect(variables["--fb-option-border-radius"]).toBe("4px");
    expect(variables["--fb-option-padding-x"]).toBe("12px");
    expect(variables["--fb-option-padding-y"]).toBe("8px");
    expect(variables["--fb-option-font-size"]).toBe("14px");
    // Element Headline & Description
    expect(variables["--fb-element-headline-font-size"]).toBe("24px");
    expect(variables["--fb-element-headline-font-weight"]).toBe("bold");
    expect(variables["--fb-element-headline-color"]).toBe("#223344");
    expect(variables["--fb-element-description-font-size"]).toBe("16px");
    expect(variables["--fb-element-description-color"]).toBe("#445566");
    // Progress Bar
    expect(variables["--fb-progress-track-height"]).toBe("4px");
    expect(variables["--fb-progress-track-bg-color"]).toBe("#667788");
    expect(variables["--fb-progress-indicator-bg-color"]).toBe("#778899");
  });

  test("keeps a dark button color as the back-button color (readable on the card)", () => {
    const styling = getBaseWorkspaceStyling({
      buttonBgColor: { light: "#1e40af" },
      cardBackgroundColor: { light: "#ffffff" },
    });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    // Dark brand already clears AA on white, so it is used verbatim.
    expect(variables["--fb-back-button-color"]).toBe("#1e40af");
  });

  test("darkens a light button color for an AA-compliant back-button color", () => {
    const styling = getBaseWorkspaceStyling({
      buttonBgColor: { light: "#f9a8c0" }, // light pink — fails contrast as text on white
      cardBackgroundColor: { light: "#ffffff" },
    });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    // The raw brand is unreadable on white, so it must be adjusted to a darker tone.
    expect(variables["--fb-back-button-color"]).toBeDefined();
    expect(variables["--fb-back-button-color"]).not.toBe("#f9a8c0");
    expect(getContrastRatio(variables["--fb-back-button-color"], "#ffffff")).toBeGreaterThanOrEqual(
      AA_CONTRAST_RATIO
    );
  });

  test("should format dimensions correctly", () => {
    const styling: TSurveyStyling = {
      ...getBaseWorkspaceStyling(),
      buttonBorderRadius: 10, // number -> px
      buttonHeight: "20", // numeric string -> px
      buttonFontSize: "1.5rem", // string -> string
    };

    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-button-border-radius"]).toBe("10px");
    expect(variables["--fb-button-height"]).toBe("20px");
    expect(variables["--fb-button-font-size"]).toBe("1.5rem");
  });

  test("should derive input-placeholder-color from inputTextColor when set", () => {
    const styling: TSurveyStyling = {
      ...getBaseWorkspaceStyling(),
      inputTextColor: { light: "#112233" },
    };
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-input-placeholder-color"]).toBeDefined();
    expect(variables["--fb-placeholder-color"]).toBeDefined();
    expect(variables["--fb-input-placeholder-color"]).toBe(variables["--fb-placeholder-color"]);
  });

  test("formatted text in the headline and description hooks inherits the theme from the hook element", () => {
    // The hook element keeps the theme value; the text inside it inherits, so a Custom CSS rule on the
    // hook reaches formatted text too (ENG-3554).
    addCustomThemeToDom({
      styling: {
        allowStyleOverwrite: true,
        elementHeadlineFontSize: 24,
        elementHeadlineColor: { light: "#223344" },
        elementDescriptionFontWeight: 300,
      },
    });
    const css = document.getElementById("formbricks__css__custom")?.innerHTML ?? "";
    const ruleFor = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0];

    expect(ruleFor("#fbjs .label-headline,\n#fbjs .label-headline *")).toContain(
      "font-size: var(--fb-element-headline-font-size) !important;"
    );
    expect(ruleFor('#fbjs [data-fb-part="headline"] *')).toBe(
      '#fbjs [data-fb-part="headline"] * {\n  font-size: inherit !important;\n  color: inherit !important;\n'
    );
    expect(ruleFor('#fbjs [data-fb-part="description"] *')).toBe(
      '#fbjs [data-fb-part="description"] * {\n  font-weight: inherit !important;\n'
    );
    // Same specificity as the `.label-headline *` rule, so it has to come after it to win.
    expect(css.indexOf('[data-fb-part="headline"] *')).toBeGreaterThan(
      css.indexOf("#fbjs .label-headline *")
    );
  });

  test("without headline or description values, no hook rule overrides the stylesheet's own", () => {
    addCustomThemeToDom({ styling: { allowStyleOverwrite: true, brandColor: { light: "#1f5f8b" } } });
    expect(document.getElementById("formbricks__css__custom")?.innerHTML).not.toContain("data-fb-part");
  });

  test("should set signature and branding text colors for dark elementHeadlineColor", () => {
    const styling = getBaseWorkspaceStyling({
      elementHeadlineColor: { light: "#202020" }, // A dark color
      brandColor: { light: "#123456" },
    });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    // For dark elementHeadlineColor ('#202020'), isLight is false, so mix with white.
    expect(variables["--fb-signature-text-color"]).toBeDefined();
    expect(variables["--fb-branding-text-color"]).toBeDefined();
  });

  test("should handle roundness 0 correctly", () => {
    const styling = getBaseWorkspaceStyling({ roundness: 0, brandColor: { light: "#123456" } });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);
    expect(variables["--fb-border-radius"]).toBe("0px");
  });

  test("should set input-background-color-selected to slate-50 for white inputBgColor", () => {
    const whiteColors = ["#fff", "#ffffff", "white"];
    whiteColors.forEach((color) => {
      const styling = getBaseWorkspaceStyling({
        inputBgColor: { light: color },
        brandColor: { light: "#123" },
      });
      addCustomThemeToDom({ styling });
      const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
      const variables = getCssVariables(styleElement);
      expect(variables["--fb-input-background-color-selected"]).toBe("var(--slate-50)");
    });
  });

  test("should mix input-background-color-selected for non-white inputBgColor", () => {
    const styling = getBaseWorkspaceStyling({
      inputBgColor: { light: "#E0E0E0" },
      brandColor: { light: "#123" },
    }); // Not white
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);
    // We can't easily test the exact mixed color without duplicating mixColor logic or having access to its exact output for these inputs.
    // So, we just check that it's defined and not the slate-50 default.
    expect(variables["--fb-input-background-color-selected"]).toBeDefined();
    expect(variables["--fb-input-background-color-selected"]).not.toBe("var(--slate-50)");
  });

  test("should not set calendar-tile-color if brandColor is undefined", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: null });
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);
    expect(variables["--fb-calendar-tile-color"]).toBeUndefined();
  });

  test("maps the upper label, the input border and the progress track radius from the styling", () => {
    addCustomThemeToDom({
      styling: getBaseWorkspaceStyling({
        roundness: 20,
        inputBorderColor: { light: "#123456" },
        elementUpperLabelColor: { light: "#654321" },
        elementUpperLabelFontSize: 14,
        elementUpperLabelFontWeight: 600,
      }),
    });
    const variables = getCssVariables(document.getElementById("formbricks__css__custom") as HTMLStyleElement);

    expect(variables["--fb-input-border-color"]).toBe("#123456");
    expect(variables["--fb-element-upper-label-color"]).toBe("#654321");
    // A chosen color is shown at full strength rather than the stylesheet's faded default.
    expect(variables["--fb-element-upper-label-opacity"]).toBe("1");
    expect(variables["--fb-element-upper-label-font-size"]).toBe("14px");
    expect(variables["--fb-element-upper-label-font-weight"]).toBe("600");
    // The progress track follows the card's roundness; it has no setting of its own.
    expect(variables["--fb-progress-track-border-radius"]).toBe("20px");
  });

  test("gives upper labels a 12px normal-weight default when the styling sets none", () => {
    addCustomThemeToDom({ styling: getBaseWorkspaceStyling() });
    const variables = getCssVariables(document.getElementById("formbricks__css__custom") as HTMLStyleElement);

    expect(variables["--fb-element-upper-label-font-size"]).toBe("12px");
    expect(variables["--fb-element-upper-label-font-weight"]).toBe("normal");
    expect(variables["--fb-element-upper-label-color"]).toBeUndefined();
    expect(variables["--fb-element-upper-label-opacity"]).toBeUndefined();
  });

  test("should not define variables for undefined styling properties", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#ABC" } }); // Only brandColor is defined
    addCustomThemeToDom({ styling });
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    const variables = getCssVariables(styleElement);

    expect(variables["--fb-brand-color"]).toBe("#ABC");
    // Check a few that would not be set
    expect(variables["--fb-heading-color"]).toBeUndefined();
    expect(variables["--fb-survey-background-color"]).toBeUndefined();
    expect(variables["--fb-input-background-color"]).toBeUndefined();
  });

  test("should apply nonce to new custom theme style element when nonce is set", () => {
    const nonce = "test-nonce-custom";
    setStyleNonce(nonce);
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling });

    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should not apply nonce when nonce is not set", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling });

    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    expect(styleElement).not.toBeNull();
    expect(styleElement.getAttribute("nonce")).toBeNull();
  });

  test("should update nonce on existing custom style element if nonce is set after creation", () => {
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling }); // Create element without nonce
    const styleElement = document.getElementById("formbricks__css__custom") as HTMLStyleElement;
    expect(styleElement.getAttribute("nonce")).toBeNull();

    const nonce = "test-nonce-custom-update";
    setStyleNonce(nonce);
    addCustomThemeToDom({ styling }); // Call again to trigger update logic

    expect(styleElement.getAttribute("nonce")).toBe(nonce);
  });

  test("should not overwrite existing nonce when updating custom theme via addCustomThemeToDom", () => {
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css__custom";
    existingElement.setAttribute("nonce", "existing-custom-nonce");
    document.head.appendChild(existingElement);

    // Don't call setStyleNonce - just verify addCustomThemeToDom doesn't overwrite
    const styling = getBaseWorkspaceStyling({ brandColor: { light: "#FF0000" } });
    addCustomThemeToDom({ styling }); // Should not overwrite since nonce already exists

    // The update logic in addCustomThemeToDom only sets nonce if it doesn't exist
    expect(existingElement.getAttribute("nonce")).toBe("existing-custom-nonce");
  });

  test("should overwrite existing nonce when setStyleNonce is called directly on custom theme", () => {
    const existingElement = document.createElement("style");
    existingElement.id = "formbricks__css__custom";
    existingElement.setAttribute("nonce", "existing-custom-nonce");
    document.head.appendChild(existingElement);

    const newNonce = "new-custom-nonce";
    setStyleNonce(newNonce); // setStyleNonce directly updates the nonce attribute

    // setStyleNonce directly updates the nonce attribute
    expect(existingElement.getAttribute("nonce")).toBe(newNonce);
  });
});
