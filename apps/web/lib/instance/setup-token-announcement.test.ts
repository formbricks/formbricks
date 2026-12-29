import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { readInstanceSetupState } from "./setup-state";
import {
  deleteGeneratedSetupToken,
  ensureGeneratedSetupToken,
  isSetupTokenOperatorSet,
  isSetupTokenRequired,
} from "./setup-token";
import {
  ANNOUNCEMENT_MAX_ATTEMPTS,
  announceSetupToken,
  announceSetupTokenOnBoot,
  warnOnE2eTestingInProduction,
} from "./setup-token-announcement";

const overrides = vi.hoisted(() => ({ IS_PRODUCTION: true, E2E_TESTING: false }));
vi.mock("@/lib/constants", () => ({
  WEBAPP_URL: "https://forms.example.com",
  SETUP_TOKEN: "operator-chosen-token",
  get IS_PRODUCTION() {
    return overrides.IS_PRODUCTION;
  },
  get E2E_TESTING() {
    return overrides.E2E_TESTING;
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("./setup-state", () => ({ readInstanceSetupState: vi.fn() }));
vi.mock("./setup-token", () => ({
  deleteGeneratedSetupToken: vi.fn(),
  ensureGeneratedSetupToken: vi.fn(),
  isSetupTokenOperatorSet: vi.fn(),
  isSetupTokenRequired: vi.fn(),
}));
// Retries without the wait.
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(() => Promise.resolve()) }));

const TOKEN = "ab".repeat(32);
let printed = "";

beforeEach(() => {
  vi.clearAllMocks();
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
    printed += chunk;
    return true;
  }) as never);
  overrides.IS_PRODUCTION = true;
  overrides.E2E_TESTING = false;
  vi.mocked(isSetupTokenRequired).mockReturnValue(true);
  vi.mocked(isSetupTokenOperatorSet).mockReturnValue(false);
  vi.mocked(readInstanceSetupState).mockResolvedValue("fresh");
  vi.mocked(ensureGeneratedSetupToken).mockResolvedValue(TOKEN);
  vi.mocked(deleteGeneratedSetupToken).mockResolvedValue(undefined);
});
afterEach(() => vi.mocked(process.stdout.write).mockRestore());

const logged = () =>
  JSON.stringify([logger.warn, logger.error, logger.info].map((fn) => vi.mocked(fn).mock.calls));

describe("announceSetupToken", () => {
  test("prints the token and the setup URL on separate lines, and logs neither", async () => {
    await announceSetupToken();

    const lines = printed.split("\n");
    expect(lines).toContain(`setup_token=${TOKEN}`);
    expect(lines).toContain("https://forms.example.com/setup/intro");
    expect(logged()).not.toContain(TOKEN);
  });

  test("never prints an operator-set token, and generates none", async () => {
    vi.mocked(isSetupTokenOperatorSet).mockReturnValue(true);

    await announceSetupToken();

    expect(printed).toContain("https://forms.example.com/setup/intro");
    expect(printed).not.toContain("operator-chosen-token");
    expect(printed).not.toContain("setup_token=");
    expect(ensureGeneratedSetupToken).not.toHaveBeenCalled();
  });

  test.each(["marked", "in-use"] as const)(
    "prints nothing on a %s instance and drops a leftover",
    async (state) => {
      vi.mocked(readInstanceSetupState).mockResolvedValue(state);

      await announceSetupToken();

      expect(printed).toBe("");
      expect(ensureGeneratedSetupToken).not.toHaveBeenCalled();
      expect(deleteGeneratedSetupToken).toHaveBeenCalledTimes(1);
    }
  );

  test("drops the token when setup finished while it was being created", async () => {
    vi.mocked(readInstanceSetupState).mockResolvedValueOnce("fresh").mockResolvedValueOnce("marked");

    await announceSetupToken();

    expect(printed).toBe("");
    expect(deleteGeneratedSetupToken).toHaveBeenCalledTimes(1);
  });

  test.each([
    { production: false, e2e: false },
    { production: true, e2e: true },
  ])(
    "does nothing, not even a query, where no token is required (production $production, E2E $e2e)",
    async ({ production, e2e }) => {
      overrides.IS_PRODUCTION = production;
      overrides.E2E_TESTING = e2e;
      vi.mocked(isSetupTokenRequired).mockReturnValue(false);

      await announceSetupToken();

      expect(printed).toBe("");
      expect(readInstanceSetupState).not.toHaveBeenCalled();
    }
  );

  test.each([
    { state: "fresh", warnings: 1 },
    { state: "marked", warnings: 0 },
    { state: "in-use", warnings: 0 },
  ] as const)(
    "warns that anyone can set up a production instance that asks for no token: $state, $warnings",
    async ({ state, warnings }) => {
      vi.mocked(isSetupTokenRequired).mockReturnValue(false);
      vi.mocked(readInstanceSetupState).mockResolvedValue(state);

      await announceSetupToken();

      expect(logger.warn).toHaveBeenCalledTimes(warnings);
      expect(printed).toBe("");
      expect(ensureGeneratedSetupToken).not.toHaveBeenCalled();
    }
  );
});

describe("announceSetupTokenOnBoot", () => {
  test("retries until the database is migrated, warning once", async () => {
    vi.mocked(readInstanceSetupState)
      .mockRejectedValueOnce(new Error("relation does not exist"))
      .mockRejectedValueOnce(new Error("relation does not exist"));

    await announceSetupTokenOnBoot();

    expect(printed).toContain(`setup_token=${TOKEN}`);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("gives up with an error instead of throwing", async () => {
    vi.mocked(readInstanceSetupState).mockRejectedValue(new Error("connection lost"));

    await expect(announceSetupTokenOnBoot()).resolves.toBeUndefined();

    expect(readInstanceSetupState).toHaveBeenCalledTimes(ANNOUNCEMENT_MAX_ATTEMPTS);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(printed).toBe("");
  });
});

describe("warnOnE2eTestingInProduction", () => {
  test.each([
    { production: true, e2e: true, warnings: 1 },
    { production: true, e2e: false, warnings: 0 },
    { production: false, e2e: true, warnings: 0 },
  ])("production $production, E2E_TESTING $e2e: $warnings", ({ production, e2e, warnings }) => {
    overrides.IS_PRODUCTION = production;
    overrides.E2E_TESTING = e2e;
    warnOnE2eTestingInProduction();
    expect(logger.warn).toHaveBeenCalledTimes(warnings);
  });
});
