import { vi } from "vitest";
import { type TWorkspaceStyling } from "@formbricks/types/workspace";
import { setStyleNonce } from "../styles";

// Mock CSS module imports
vi.mock("@/styles/global.css?inline", () => ({ default: ".global {}" }));
vi.mock("@/styles/preflight.css?inline", () => ({ default: ".preflight {}" }));
vi.mock("../../../../../apps/web/modules/ui/components/editor/styles-editor-frontend.css?inline", () => ({
  default: ".editor {}",
}));

// Mock color utility functions if they have complex dependencies or for controlled testing
// For now, we assume they work as expected or are simple enough not to need mocking here.
// If isLight or mixColor had external dependencies or complex logic, you might mock them:
// vi.mock('@/lib/color', () => ({
//   isLight: vi.fn(),
//   mixColor: vi.fn(),
// }));

// Helper to create a base TWorkspaceStyling object with all properties set to null or a default
export const getBaseWorkspaceStyling = (overrides: Partial<TWorkspaceStyling> = {}): TWorkspaceStyling => {
  return {
    brandColor: null,
    cardBackgroundColor: null,
    cardBorderColor: null,

    inputBorderColor: null,
    roundness: null, // defaults to 8 in addCustomThemeToDom if null here
    hideProgressBar: null,
    allowStyleOverwrite: false,
    highlightBorderColor: null,
    isLogoHidden: null,
    ...overrides,
  };
};

export const getCssVariables = (styleElement: HTMLStyleElement | null): Record<string, string> => {
  if (!styleElement || !styleElement.innerHTML) return {};
  const cssText = styleElement.innerHTML;
  const rootMatch = cssText.match(/#fbjs\s*{\s*([^}]*?)\s*}/);
  if (!rootMatch || !rootMatch[1]) return {};

  const variables: Record<string, string> = {};
  const lines = rootMatch[1]
    .trim()
    .split(";")
    .filter((line) => line.trim() !== "");
  lines.forEach((line) => {
    const parts = line.split(":");
    if (parts.length === 2) {
      variables[parts[0].trim()] = parts[1].trim();
    }
  });
  return variables;
};

export const setUpStylesTest = () => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  setStyleNonce(undefined);
};

export const cleanUpStylesTest = () => {
  const styleElement = document.getElementById("formbricks__css__custom");
  if (styleElement) {
    styleElement.remove();
  }
  setStyleNonce(undefined);
};
