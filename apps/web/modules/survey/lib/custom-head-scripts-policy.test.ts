import { beforeEach, describe, expect, test, vi } from "vitest";
import { areCustomHeadScriptsEnabled, canRunCustomHeadScripts } from "./custom-head-scripts-policy";

const config = vi.hoisted(() => ({
  isCloud: false,
  optIn: false,
  appOrigins: ["https://app.example.com"],
  extraOrigins: [] as string[],
  publicUrl: undefined as string | undefined,
}));

vi.mock("@/lib/constants", () => ({
  get IS_FORMBRICKS_CLOUD() {
    return config.isCloud;
  },
  get ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN() {
    return config.optIn;
  },
  get AUTH_TRUSTED_ORIGINS() {
    return config.appOrigins;
  },
  get BETTER_AUTH_ENV_TRUSTED_ORIGINS() {
    return config.extraOrigins;
  },
}));

vi.mock("@/lib/env", () => ({
  env: {
    get PUBLIC_URL() {
      return config.publicUrl;
    },
  },
}));

const APP_HOST = "app.example.com";
const SURVEY_HOST = "surveys.example.com";

beforeEach(() => {
  config.isCloud = false;
  config.optIn = false;
  config.appOrigins = [`https://${APP_HOST}`];
  config.extraOrigins = [];
  config.publicUrl = undefined;
});

describe("custom head scripts policy", () => {
  test("a single-domain instance runs no head scripts", () => {
    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(APP_HOST)).toBe(false);
  });

  test("a single-domain instance runs them once the operator opts in", () => {
    config.optIn = true;

    expect(areCustomHeadScriptsEnabled()).toBe(true);
    expect(canRunCustomHeadScripts(APP_HOST)).toBe(true);
  });

  test("with a separate survey domain they run there and nowhere else", () => {
    config.publicUrl = `https://${SURVEY_HOST}`;

    expect(areCustomHeadScriptsEnabled()).toBe(true);
    expect(canRunCustomHeadScripts(SURVEY_HOST)).toBe(true);
    expect(canRunCustomHeadScripts(APP_HOST)).toBe(false);
    expect(canRunCustomHeadScripts("10.0.0.5:3000")).toBe(false);
    expect(canRunCustomHeadScripts(null)).toBe(false);
  });

  test.each([
    ["the same URL", `https://${APP_HOST}`],
    ["another port", `https://${APP_HOST}:8443`],
  ])("PUBLIC_URL on the app's hostname is not a separate domain: %s", (_, publicUrl) => {
    config.publicUrl = publicUrl;

    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(new URL(publicUrl).host)).toBe(false);
  });

  test("PUBLIC_URL on any hostname the app signs users in on is not a separate domain", () => {
    config.appOrigins = ["https://internal.example.com", `https://${APP_HOST}:8443`];
    config.publicUrl = `https://${APP_HOST}`;

    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(APP_HOST)).toBe(false);
  });

  test.each([
    `https://${SURVEY_HOST}`,
    `https://${SURVEY_HOST}:8443`,
    "https://*.example.com",
    "*.example.com",
    "https://survey?.example.com",
    `https:${SURVEY_HOST}`,
    `http*://${SURVEY_HOST}`,
    `http?://${SURVEY_HOST}`,
    `HTTPS://SURVEYS.example.com/`,
  ])("PUBLIC_URL covered by an extra trusted origin is not a separate domain: %s", (origin) => {
    config.extraOrigins = ["https://partner.test", origin];
    config.publicUrl = `https://${SURVEY_HOST}`;

    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(SURVEY_HOST)).toBe(false);
  });

  test.each(
    [
      `https://${SURVEY_HOST}:844*`,
      `https://${SURVEY_HOST}:84?3`,
      `https://${SURVEY_HOST}:*`,
      `https://${SURVEY_HOST}?8443`,
      `${SURVEY_HOST}:844*`,
      "https://surveys*43",
      "surveys*:8443",
      String.raw`https://surveys\.example.com:*`,
    ].flatMap((origin) => [
      [origin, SURVEY_HOST],
      [origin, `${SURVEY_HOST}:8443`],
      [origin, `${SURVEY_HOST}:8444`],
    ])
  )(
    "a trusted origin with a wildcard or escape covers the survey hostname on any port: %s, %s",
    (origin, host) => {
      config.extraOrigins = [origin];
      config.publicUrl = `https://${host}`;

      expect(areCustomHeadScriptsEnabled()).toBe(false);
      expect(canRunCustomHeadScripts(host)).toBe(false);
    }
  );

  test.each([
    "https://alt.example.com",
    "https://*.partner.test",
    "https://surveysXexample.com",
    "https://example.com",
    "https://alt.example.com:844*",
    "https://alt*43",
    "https://surveys.example.c?",
    "https://surveys.example?443",
    String.raw`https://alt\.example.com:*`,
  ])("an extra trusted origin on another hostname changes nothing: %s", (origin) => {
    config.extraOrigins = [origin];
    config.publicUrl = `https://${SURVEY_HOST}`;

    expect(canRunCustomHeadScripts(SURVEY_HOST)).toBe(true);
  });

  test("a `?` in a trusted origin stands for one character", () => {
    config.extraOrigins = ["https://surveys.example.co?"];

    config.publicUrl = "https://surveys.example.company";
    expect(areCustomHeadScriptsEnabled()).toBe(true);

    config.publicUrl = `https://${SURVEY_HOST}`;
    expect(areCustomHeadScriptsEnabled()).toBe(false);
  });

  test("an extra trusted origin is normalized before it is compared", () => {
    config.extraOrigins = ["https://umfragen.müller.example"];
    config.publicUrl = "https://umfragen.xn--mller-kva.example";

    expect(areCustomHeadScriptsEnabled()).toBe(false);
  });

  test("they stay off when no app URL is configured to compare with", () => {
    config.appOrigins = [];
    config.publicUrl = `https://${SURVEY_HOST}`;

    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(SURVEY_HOST)).toBe(false);
  });

  test("Formbricks Cloud never runs them, opt-in or not", () => {
    config.isCloud = true;
    config.optIn = true;
    config.publicUrl = `https://${SURVEY_HOST}`;

    expect(areCustomHeadScriptsEnabled()).toBe(false);
    expect(canRunCustomHeadScripts(SURVEY_HOST)).toBe(false);
  });
});
