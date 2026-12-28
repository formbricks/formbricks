import { afterEach, vi } from "vitest";
import type { TRenderOptions } from "../render";

export const mockOnClick = () => vi.fn<TRenderOptions["onClick"]>();

export const shadowOf = (host: HTMLElement): ShadowRoot => {
  if (!host.shadowRoot) throw new Error("expected an open shadow root");
  return host.shadowRoot;
};

export const styleText = (host: HTMLElement): string =>
  shadowOf(host).querySelector("style")?.textContent ?? "";

/**
 * The declarations for `.fb-creative-button`, outside any media query or inside the phone one. jsdom
 * builds no CSSOM for a style element inside a shadow root, so its text is parsed through the document.
 */
export const buttonRule = (
  host: HTMLElement,
  media?: string,
  selector = ".fb-creative-button"
): CSSStyleDeclaration => {
  const parser = document.createElement("style");
  parser.textContent = styleText(host);
  document.head.append(parser);
  const rules = Array.from(parser.sheet?.cssRules ?? []);
  parser.remove();
  const scope = media
    ? Array.from(
        rules.find(
          (rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText === media
        )?.cssRules ?? []
      )
    : rules;
  const matching = scope.filter(
    (candidate): candidate is CSSStyleRule =>
      candidate instanceof CSSStyleRule && candidate.selectorText === selector
  );
  if (matching.length === 0) throw new Error(`no ${selector} rule${media ? ` in ${media}` : ""}`);
  // Every rule for the selector in that scope, later ones winning, as the cascade reads them.
  const declarations = document.createElement("div").style;
  declarations.cssText = matching.map(({ style }) => style.cssText).join(";");
  return declarations;
};

export const PHONE = "(max-width: 767.98px)";

afterEach(() => {
  document.body.replaceChildren();
});
