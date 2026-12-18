import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { createExactAllowlist, describeUrlForLog } from "./mcp-exact-allowlist";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());

describe("describeUrlForLog", () => {
  test("keeps origin and path, drops query, fragment and credentials", () => {
    expect(describeUrlForLog("https://user:pw@example.com:8443/a/b?token=secret#frag")).toBe(
      "https://example.com:8443/a/b"
    );
  });

  test("replaces an unparseable value with a placeholder", () => {
    expect(describeUrlForLog("not a url with secret")).toBe("(invalid URL)");
  });

  test("caps the length", () => {
    expect(describeUrlForLog(`https://example.com/${"a".repeat(1000)}`)).toHaveLength(200);
  });
});

describe("createExactAllowlist", () => {
  const build = (operator: readonly string[] | undefined) =>
    createExactAllowlist({
      builtIn: ["https://built-in.example.com/a"],
      readOperatorEntries: () => operator,
      logField: "entries",
      logMessage: "operator entries",
    });

  test("merges built-in and operator entries and matches exactly", () => {
    const allowed = build(["https://op.example.com/b"])();

    expect(allowed.has("https://built-in.example.com/a")).toBe(true);
    expect(allowed.has("https://op.example.com/b")).toBe(true);
    for (const near of [
      "https://built-in.example.com/a/",
      "https://built-in.example.com/a?x=1",
      "https://built-in.example.com/",
      "https://BUILT-IN.example.com/a",
    ]) {
      expect(allowed.has(near)).toBe(false);
    }
  });

  test("builds once and logs operator entries once, without query strings", () => {
    const get = build(["https://op.example.com/b?secret=1"]);

    expect(get()).toBe(get());
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith({ entries: ["https://op.example.com/b"] }, "operator entries");
  });

  test("does not log when the operator added nothing", () => {
    build(undefined)();
    build([])();

    expect(logger.info).not.toHaveBeenCalled();
  });
});
