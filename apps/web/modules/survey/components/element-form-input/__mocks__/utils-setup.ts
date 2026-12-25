import { vi } from "vitest";

vi.mock("@/lib/i18n/utils", async () => {
  const actual = await vi.importActual("@/lib/i18n/utils");
  return {
    ...actual,
    isLabelValidForAllLanguages: vi.fn(),
  };
});
