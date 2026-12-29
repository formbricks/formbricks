import { type Page, expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { type AddressInfo } from "node:net";

/**
 * The customer-style host page the JS SDK journeys load: the SDK snippet, a per-response CSP nonce, and
 * `formbricks.on()` listeners collecting every lifecycle event into `window.formbricksEvents`.
 */
const HTML_TEMPLATE = `<head>
  <script type="text/javascript" nonce="CSP_NONCE">
    // An AMD loader stub, kept for the whole page life, so both UMD bundles (the SDK and the lazily
    // loaded survey renderer) must still take their browser-global branch on an AMD page (ENG-3657).
    window.define = function () {};
    window.define.amd = {};
  </script>
  <script type="text/javascript" nonce="CSP_NONCE">
    !(function () {
      var t = document.createElement("script");
      (t.type = "text/javascript"), (t.async = !0), (t.src = "SDK_SCRIPT_URL");
      var e = document.getElementsByTagName("script")[0];
      t.onload = function(){
        if (window.formbricks) {
          // formbricks.on() is the only JS subscription surface (ENG-1814); registered before
          // setup(), which the API promises works. Same names as the GTM dataLayer pushes.
          window.formbricksEvents = [];
          ["formbricks_survey_shown", "formbricks_response_submitted", "formbricks_survey_closed"].forEach(
            function (name) {
              window.formbricks.on(name, function (payload) {
                window.formbricksEvents.push(Object.assign({ event: name }, payload));
              });
            }
          );
          // The host page's CSP has no 'unsafe-inline' for styles, so the renderer's <style> elements
          // only apply because they carry this nonce. Called before setup(), as the docs require.
          window.formbricks.setNonce("CSP_NONCE");
          window.formbricks.setup(SETUP_CONFIG);
        } else {
          console.error("Formbricks library failed to load properly. The formbricks object is not available.");
        }
      };
      e.parentNode.insertBefore(t, e);
    })();
  </script>
</head>

<body>
  <p>This is my sample page using the Formbricks JS javascript widget</p>
</body>
`;

// A customer-style policy for the host page, built from what the CSP section of the framework guide
// (docs/surveys/website-app-surveys/framework-guides.mdx) tells customers to allow: the SDK host in
// script-src/connect-src, and a per-response nonce instead of 'unsafe-inline' for styles. Anything the
// SDK or the survey renderer needs beyond this shows up as a violation and fails the journey.
// 'strict-dynamic' and reCAPTCHA are deliberately not covered (ENG-1878).
export const buildHostCsp = (nonce: string, appUrl: string): string =>
  [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' ${appUrl}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `connect-src ${appUrl}`,
    `img-src ${appUrl}`,
    `font-src ${appUrl}`,
  ].join("; ");

/**
 * The app's origin from the project's `baseURL`, for code that cannot take the `baseURL` fixture (a
 * `beforeAll` hook). `playwright.config.ts` always sets it, from `PLAYWRIGHT_BASE_URL` when given, so a
 * missing value is a broken config rather than a reason to guess a port.
 */
export const configuredAppUrl = (): string => {
  const { baseURL } = test.info().project.use;
  if (!baseURL) throw new Error("playwright.config.ts sets no baseURL for this project");
  return new URL(baseURL).origin;
};

/**
 * The two web SDK scripts the server serves until 7.0 (ADR 0072): the old JS Core, and the web shell with
 * SDK Core inside. The SDK journeys run against both.
 */
export const SDK_SCRIPTS = [
  { name: "old JS Core", path: "/js/formbricks.umd.cjs" },
  { name: "web shell", path: "/js/sdk/web.umd.cjs" },
] as const;

export interface SdkHostPage {
  url: string;
  close: () => Promise<void>;
}

/**
 * Serves the host page for the app at `appUrl` (the Playwright `baseURL`). The workspace is read on every
 * request, so a server started before the test knows its workspace serves the right one. `port` 0 picks
 * a free port, which keeps parallel workers apart.
 */
export const serveSdkHostPage = async ({
  appUrl,
  getWorkspaceId,
  port = 0,
  setupOptions = {},
  buildCsp = buildHostCsp,
  scriptPath = "/js/formbricks.umd.cjs",
}: {
  appUrl: string;
  getWorkspaceId: () => string;
  port?: number;
  setupOptions?: Record<string, unknown>;
  buildCsp?: (nonce: string, appUrl: string) => string;
  /** Which SDK script the page loads, one of `SDK_SCRIPTS`. */
  scriptPath?: string;
}): Promise<SdkHostPage> => {
  const origin = new URL(appUrl).origin;
  const server = http.createServer((_, res) => {
    const nonce = randomBytes(16).toString("base64");
    const htmlContent = HTML_TEMPLATE.replace(
      "SETUP_CONFIG",
      JSON.stringify({ ...setupOptions, workspaceId: getWorkspaceId(), appUrl: origin }).replaceAll(
        "<",
        String.raw`\u003c`
      )
    )
      .replace("SDK_SCRIPT_URL", `${origin}${scriptPath}`)
      .replaceAll("APP_URL", origin)
      .replaceAll("CSP_NONCE", nonce);
    res.writeHead(200, {
      "Content-Type": "text/html",
      "Content-Security-Policy": buildCsp(nonce, origin),
    });
    res.end(htmlContent);
  });

  await new Promise<void>((resolve) => {
    server.listen(port, () => resolve());
  });

  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

type TCspViolation = { directive: string; blockedURI: string; sourceFile: string; sample: string };

/** Fires a code action; runs in the page, through `page.evaluate`. */
export const trackAction = (key: string) => {
  const sdk = (window as unknown as { formbricks?: { track: (actionKey: string) => Promise<unknown> } })
    .formbricks;
  if (!sdk) throw new Error("Formbricks SDK is not loaded");
  return sdk.track(key);
};

/** Loads the host page and fires the seeded survey's code action once the SDK is there. */
export const showSurveyOnHostPage = async (page: Page, hostUrl: string, actionKey: string) => {
  await page.goto(hostUrl);
  await page.waitForFunction(
    () => Boolean((window as unknown as { formbricks?: unknown }).formbricks),
    null,
    {
      timeout: 120000,
    }
  );
  await page.evaluate(trackAction, actionKey);
};

/**
 * Waits until the SDK has saved a display of the survey. It does so a moment after the survey shows, and
 * that save writes its whole state, which would undo an `ageDisplays` that ran in between.
 */
export const expectDisplaySaved = (page: Page, surveyId: string) =>
  expect
    .poll(() => page.evaluate(() => localStorage.getItem("formbricks-js") ?? ""), {
      message: "the SDK did not save the display",
    })
    .toMatch(new RegExp(String.raw`"displays":\[[^\]]*"${surveyId}"`));

/** Makes the visitor's saved displays of a survey `days` older, as if they came back that much later. */
export const ageDisplays = (page: Page, surveyId: string, days: number) =>
  page.evaluate(
    ({ surveyId, ms }) => {
      const saved = JSON.parse(localStorage.getItem("formbricks-js") ?? "{}") as {
        user?: { data?: { displays?: { surveyId: string; createdAt: string }[] } };
      };
      const displays = (saved.user?.data?.displays ?? []).filter((display) => display.surveyId === surveyId);
      for (const display of displays) {
        display.createdAt = new Date(new Date(display.createdAt).getTime() - ms).toISOString();
      }
      localStorage.setItem("formbricks-js", JSON.stringify(saved));
      return displays.length;
    },
    { surveyId, ms: days * 24 * 60 * 60 * 1000 }
  );

// Registered before navigation so nothing the page does is missed. Each document starts its own list.
export const collectCspViolations = async (page: Page): Promise<string[]> => {
  await page.addInitScript(() => {
    const violations: TCspViolation[] = [];
    (window as unknown as { __cspViolations: TCspViolation[] }).__cspViolations = violations;
    document.addEventListener(
      "securitypolicyviolation",
      (event) => {
        violations.push({
          directive: event.effectiveDirective,
          blockedURI: event.blockedURI,
          sourceFile: event.sourceFile,
          sample: event.sample,
        });
      },
      true
    );
  });

  // The browser's own console report too, in case a violation fires before the listener exists.
  const consoleMessages: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) consoleMessages.push(message.text());
  });
  return consoleMessages;
};

export const expectNoCspViolations = async (page: Page, consoleMessages: string[]): Promise<void> => {
  const violations = await page.evaluate(
    () => (window as unknown as { __cspViolations?: TCspViolation[] }).__cspViolations ?? []
  );
  expect(
    { violations, consoleMessages },
    `CSP violations on ${page.url()}:\n${JSON.stringify({ violations, consoleMessages }, null, 2)}`
  ).toEqual({ violations: [], consoleMessages: [] });
};
