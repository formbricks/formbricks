// @vitest-environment node
import { beforeAll, describe, expect, test } from "vitest";
import { JSDOM, VirtualConsole, requestInterceptor } from "jsdom";
import { buildOldJsCoreFile, buildWebShellFile } from "@/tests/build";
import {
  APP_URL,
  WORKSPACE_ID,
  codeAction,
  createFakeServer,
  makeSurvey,
  makeWorkspaceState,
} from "@/tests/fixtures";

/*
 * The install snippet customers paste into their pages, run as a browser runs it: an inline script that
 * adds the SDK's <script> tag, which jsdom fetches and runs. Both scripts the server serves until 7.0
 * (ADR 0072) are checked: a site switches to the web shell by changing the snippet's URL, and at 7.0 the old
 * URL serves the web shell, so the old snippet must set up either one. The onload snippet runs too: it is
 * the control that shows this page loads and sets up the SDK at all, so a red setTimeout case means the old
 * snippet broke, not the harness.
 *
 * Until ENG-3657 the snippet called `setup()` from `setTimeout(..., 500)` instead of the script's `onload`.
 * Customers still have that snippet on their pages, so it has to keep working (ENG-7957). It throws when
 * the script takes longer than 500 ms to load; that is the old snippet's own limit, not tested here.
 */

/** The snippet the app and the docs show: `setup()` runs from the script's `onload`. */
const onloadSnippet = (scriptPath: string): string => `!function(){
    var appUrl = "${APP_URL}";
    var workspaceId = "${WORKSPACE_ID}";
var t=document.createElement("script");t.type="text/javascript",t.async=!0,t.src=appUrl+"${scriptPath}";t.onload=function(){window.formbricks.setup({workspaceId: workspaceId, appUrl: appUrl})};var e=document.getElementsByTagName("script")[0];e.parentNode.insertBefore(t,e)}();`;

/** The snippet shown before ENG-3657, copied as it was: `setup()` runs 500 ms after the tag is added. */
const setTimeoutSnippet = (scriptPath: string): string => `!function(){
    var appUrl = "${APP_URL}";
    var workspaceId = "${WORKSPACE_ID}";
var t=document.createElement("script");t.type="text/javascript",t.async=!0,t.src=appUrl+"${scriptPath}";var e=document.getElementsByTagName("script")[0];e.parentNode.insertBefore(t,e),setTimeout(function(){window.formbricks.setup({workspaceId: workspaceId, appUrl: appUrl})},500)}();`;

const SNIPPETS = [
  { name: "the onload snippet", build: onloadSnippet },
  { name: "the old setTimeout snippet", build: setTimeoutSnippet },
];

const SCRIPTS = [
  { name: "the old JS Core", path: "/js/formbricks.umd.cjs", build: buildOldJsCoreFile },
  { name: "the web shell", path: "/js/sdk/web.umd.cjs", build: buildWebShellFile },
];

/** Each script's built file, by its path on the app's origin. */
const builtFiles = new Map<string, string>();

beforeAll(async () => {
  for (const script of SCRIPTS) builtFiles.set(APP_URL + script.path, await script.build());
}, 60_000);

/** Serves each SDK file at its URL on the app's origin, records each load, and fails every other request. */
const serveSdkFiles = (fetched: string[]) =>
  requestInterceptor((request) => {
    const file = builtFiles.get(request.url);
    if (file === undefined) return new Response("", { status: 404 });
    fetched.push(request.url);
    return new Response(file, { headers: { "Content-Type": "application/javascript" } });
  });

/** A customer's page with the snippet in its <head>, the fake server behind `fetch`. */
const loadCustomerPage = (snippet: string) => {
  const server = createFakeServer({
    workspace: makeWorkspaceState([makeSurvey("survey-1", codeAction("a"))]),
  });
  const fetched: string[] = [];
  // A throw in the snippet or the SDK, or a script that fails to load. jsdom reports stubs it does not
  // implement ("not-implemented") the same way; those are not the page's errors.
  const scriptErrors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error & { type?: string }) => {
    if (error.type !== "not-implemented") scriptErrors.push(error.message);
  });

  const dom = new JSDOM(
    `<!doctype html><html><head><script type="text/javascript">${snippet}</script></head><body><p>A customer's page</p></body></html>`,
    {
      url: "https://shop.example.test/",
      runScripts: "dangerously",
      resources: { interceptors: [serveSdkFiles(fetched)] },
      pretendToBeVisual: true,
      virtualConsole,
      beforeParse: (window) => {
        window.fetch = server.fetch as typeof fetch;
      },
    }
  );
  const page = dom.window as unknown as Window & { dataLayer?: { event: string }[] };

  return {
    server,
    fetched,
    scriptErrors,
    setupEvents: () =>
      (page.dataLayer ?? []).filter((entry) => entry.event === "formbricks_setup_successful"),
    saved: (): Record<string, unknown> | null => {
      const value = page.localStorage.getItem("formbricks-js");
      return value ? (JSON.parse(value) as Record<string, unknown>) : null;
    },
    close: () => {
      dom.window.close();
    },
  };
};

describe.each(SCRIPTS)("the install snippet with $name", (script) => {
  test.each(SNIPPETS)("$name loads the script and completes setup", async (snippet) => {
    const page = loadCustomerPage(snippet.build(script.path));

    try {
      await expect
        .poll(() => page.setupEvents(), { timeout: 5_000 })
        .toEqual([
          expect.objectContaining({ formbricks: expect.objectContaining({ workspaceId: WORKSPACE_ID }) }),
        ]);

      expect(page.fetched).toEqual([APP_URL + script.path]);
      expect(page.server.requests.filter((request) => request.url.includes("/environment"))).toHaveLength(1);
      expect(page.saved()).toMatchObject({ workspaceId: WORKSPACE_ID, appUrl: APP_URL });
      expect(page.scriptErrors).toEqual([]);
    } finally {
      page.close();
    }
  });
});
