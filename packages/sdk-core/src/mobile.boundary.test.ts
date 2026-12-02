import { beforeAll, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import type { TSdkCore, TToShell } from "@/bridge/types";
import { PACKAGE_ROOT, type TBuiltFile, buildInMemory } from "@/tests/build";
import { APP_URL, WORKSPACE_ID, environmentBody, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";

/**
 * The mobile build boundary (spec "Testing Decisions" 3). Mobile shells run the mobile file in
 * JavaScriptCore or a hidden WebView with CSP `default-src 'none'`, where nothing past the runtime
 * baseline exists and `eval` is refused. These checks run the real built file, not the sources.
 */

/** Where web-only code lives: the web build's own folder and the packages only the web uses. */
const WEB_ONLY_PARTS = [
  /\/sdk-core\/src\/web\//,
  /\/packages\/creatives\//,
  /show-conditions/,
  /no-code-action/,
  /\/visit\//,
  /creatives/,
];

let mobile: TBuiltFile;
let web: TBuiltFile;

beforeAll(async () => {
  // One after the other: the target is read from the environment when the config loads.
  mobile = await buildInMemory("mobile");
  web = await buildInMemory("web");
}, 60_000);

describe("what goes into the mobile file", () => {
  test("no web-only part is in the bundler's input list", () => {
    const webOnly = mobile.moduleIds.filter((id) => WEB_ONLY_PARTS.some((part) => part.test(id)));
    expect(webOnly).toEqual([]);
  });

  test("the check can see a web-only part: the web build has one", () => {
    expect(web.moduleIds.some((id) => WEB_ONLY_PARTS.some((part) => part.test(id)))).toBe(true);
  });

  test.each(["mobile", "web"] as const)("the %s file contains no eval( or new Function(", (target) => {
    const { code } = target === "mobile" ? mobile : web;
    expect(code).not.toMatch(/\beval\s*\(/);
    expect(code).not.toMatch(/new\s+Function\s*\(/);
  });
});

/**
 * A fake mobile shell around a bare `vm` context. The context holds only the runtime baseline: the
 * JS language (a fresh V8 realm, so `Promise`, `JSON`, `Date`, `Math`, `Intl`, minus V8's own extras)
 * plus `setTimeout` and `clearTimeout`. Code generation from strings is off, as under a CSP without `unsafe-eval`.
 */
const startInBareContext = (code: string) => {
  const context = vm.createContext(
    { setTimeout, clearTimeout },
    { codeGeneration: { strings: false, wasm: false } }
  );
  // V8 gives every realm a `console` and `WebAssembly`; neither is in the baseline, and older iOS
  // JavaScriptCore has no `console`.
  vm.runInContext("delete globalThis.console; delete globalThis.WebAssembly;", context);
  vm.runInContext(code, context, { filename: "mobile.umd.cjs" });

  const sent: TToShell[] = [];
  const workspace = makeWorkspaceState({ surveys: [makeSurvey({ id: "survey-1" })] });
  // Like a real shell, it answers on a later turn, never from inside `send`.
  const host = {
    send: (json: string) => {
      const message = JSON.parse(json) as TToShell;
      sent.push(message);
      if (message.type === "http.request" && message.url.includes("/environment")) {
        setTimeout(() => {
          core.receive(
            JSON.stringify({
              type: "http.response",
              id: message.id,
              status: 200,
              headers: {},
              body: environmentBody(workspace),
            })
          );
        }, 0);
      }
    },
  };
  // The host function lives outside the context, as a native shell's bridge does.
  const factory = vm.runInContext("globalThis.formbricksSdkCore.createSdkCore", context) as (
    h: typeof host
  ) => TSdkCore;
  const core = factory(host);
  const contextKeys = vm.runInContext("Object.keys(globalThis)", context) as string[];
  return { core, sent, contextKeys };
};

const waitFor = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200 && !check(); attempt += 1) {
    await new Promise((done) => setTimeout(done, 5));
  }
};

describe("the mobile file in a bare engine", () => {
  test("runs start → ready → setup → track with a fake host", async () => {
    const { core, sent, contextKeys } = startInBareContext(mobile.code);
    // The UMD wrapper adds only its own global.
    expect(contextKeys.sort()).toEqual(["clearTimeout", "formbricksSdkCore", "setTimeout"]);

    core.receive(
      JSON.stringify({
        type: "start",
        protocol: 1,
        features: [],
        platform: "android",
        sdkVersion: "2.5.0",
        saved: null,
        logLevel: "debug",
        debug: false,
      })
    );
    expect(sent[0]).toMatchObject({ type: "ready", protocol: 1 });

    core.receive(
      JSON.stringify({
        type: "command",
        id: "setup-1",
        name: "setup",
        args: { workspaceId: WORKSPACE_ID, appUrl: APP_URL },
      })
    );
    await waitFor(() => sent.some((message) => message.type === "command.result"));
    expect(sent.find((message) => message.type === "command.result")).toEqual({
      type: "command.result",
      id: "setup-1",
      ok: true,
    });

    core.receive(
      JSON.stringify({ type: "command", id: "track-1", name: "track", args: { code: "checkout" } })
    );
    await waitFor(() => sent.some((message) => message.type === "survey.show"));

    const show = sent.find((message) => message.type === "survey.show");
    expect(show).toMatchObject({ props: { survey: { id: "survey-1" }, workspaceId: WORKSPACE_ID } });
    expect(
      sent.find((message) => message.type === "command.result" && message.id === "track-1")
    ).toMatchObject({
      ok: true,
    });
    core.receive(JSON.stringify({ type: "stop" }));
  });
});

describe("the mobile file's version", () => {
  test("a changed mobile file comes with a version bump (mobile-build.json)", () => {
    const record = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "mobile-build.json"), "utf8")) as {
      version: string;
      sha256: string;
    };
    const { version } = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as {
      version: string;
    };

    const fix =
      "The mobile file changed, so two different files would share a version. Bump `version` in " +
      "packages/sdk-core/package.json (patch = a fix, minor = a new optional message, major = a protocol " +
      "bump), then run `pnpm --filter @formbricks/sdk-core build && pnpm --filter @formbricks/sdk-core record-mobile-build`.";
    expect({ version, sha256: mobile.sha256 }, fix).toEqual(record);
  });
});
