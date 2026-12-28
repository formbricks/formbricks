import { vi } from "vitest";
import { mockT } from "./translation";

// Keep the real localization fallback. A hand-rolled mirror masked ENG-2001.
vi.mock("@/lib/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n")>();
  return { ...actual, getTranslations: () => mockT };
});
