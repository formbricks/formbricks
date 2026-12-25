import { createInstance } from "i18next";
import { beforeEach, vi } from "vitest";

// In cimode i18next returns the key, so the spy keeps the full translation signature.
const i18n = createInstance();
await i18n.init({ lng: "cimode", resources: {} });
vi.spyOn(i18n, "t");
export const mockT = i18n.t;

beforeEach(() => {
  vi.mocked(mockT).mockClear();
});
