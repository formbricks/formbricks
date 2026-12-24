import { beforeEach, vi } from "vitest";
import type { TCustomCssInput, TCustomCssStored } from "@formbricks/types/custom-css";
import { cache } from "@/lib/cache";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { processCustomCss } from "@/modules/custom-css/processor";
import { getCustomCssPlanAllowed } from "../access";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    workspace: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));
vi.mock("@/modules/brand-kits/lib/kit-cache", () => ({ invalidateBrandKitCaches: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

// The processor is W1's module; its contract is mocked here so this suite tests the save rules only.
vi.mock("@/modules/custom-css/processor", () => ({
  CUSTOM_CSS_PROCESSOR_VERSION: 7,
  processCustomCss: vi.fn(),
  normalizeCustomCssInput: (input: TCustomCssInput | null | undefined) => {
    if (!input) return null;
    const light = input.light?.trim() ? input.light : null;
    const dark = input.dark?.trim() ? input.dark : null;
    return light === null && dark === null ? null : { light, dark };
  },
}));

vi.mock("../access");

export const stored = (
  light: string | null,
  dark: string | null,
  processorVersion = 7
): TCustomCssStored => ({
  light: light === null ? null : { source: light, compiled: `@layer fb-survey{${light}}` },
  dark: dark === null ? null : { source: dark, compiled: `@layer fb-survey-dark{${dark}}` },
  processorVersion,
});

export const processedOk = (input: TCustomCssInput) => ({
  ok: true as const,
  compiled: {
    light: input.light === null ? null : `COMPILED(${input.light})`,
    dark: input.dark === null ? null : `COMPILED_DARK(${input.dark})`,
  },
  warnings: [
    {
      code: "import_removed" as const,
      scope: "survey" as const,
      appearance: "light" as const,
      line: 1,
      column: 1,
      reason: "@import is not supported",
    },
  ],
  processorVersion: 7,
});

export const syntaxError = {
  code: "syntax_error" as const,
  scope: "survey" as const,
  appearance: "light" as const,
  line: 2,
  column: 4,
  reason: "Unexpected token",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(applyRateLimit).mockReset();
  vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
  vi.mocked(processCustomCss).mockImplementation(({ input }: { input: TCustomCssInput }) =>
    processedOk(input)
  );
  vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });
});
