import { vi } from "vitest";

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: {
      ...original.env,
      get AI_TIMEOUT_MULTIPLIER() {
        return aiTimeoutEnv.multiplier;
      },
    },
  };
});

vi.mock("@/lib/ai/service", () => ({
  generateOrganizationAIObject: vi.fn(),
}));

export const workspaceId = "clxx1234567890123456789012";

export const generateInput = {
  workspaceId,
  type: "link" as const,
  prompt: "Create a customer onboarding feedback survey for new SaaS users.",
};

interface GeneratedElementOverrides {
  type: string;
  headline: string;
  subheader?: string | null;
  required?: boolean;
  placeholder?: string | null;
  longAnswer?: boolean | null;
  choices?: string[] | null;
  rows?: string[] | null;
  columns?: string[] | null;
  lowerLabel?: string | null;
  upperLabel?: string | null;
  scale?: "number" | "smiley" | "star" | null;
  range?: string | null;
  format?: "M-d-y" | "d-M-y" | "y-M-d" | null;
}

export function generatedElement(overrides: GeneratedElementOverrides) {
  return {
    subheader: null,
    required: false,
    placeholder: null,
    longAnswer: null,
    choices: null,
    rows: null,
    columns: null,
    lowerLabel: null,
    upperLabel: null,
    scale: null,
    range: null,
    format: null,
    ...overrides,
  };
}

export { aiTimeoutEnv };
