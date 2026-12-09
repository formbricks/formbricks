import { beforeAll, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import type { TSdkCore, TToShell } from "@/bridge/types";
import { PACKAGE_ROOT, type TBuiltFile, buildInMemory } from "@/tests/build";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  makeSurvey,
  makeTargetingList,
  surveyBody,
} from "@/tests/fixtures";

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

  test("the mobile file calls no built-in newer than ES2020, on any path", () => {
    // The bare-engine run below only reaches the paths its flow takes; this catches the rest by name.
    // `.with(` and `.any(` are left to the run: as bare names they are too common to scan for.
    const used = NEWER_THAN_ES2020.filter((name) => {
      const last = name.split(".").at(-1) ?? name;
      if (last === "with" || last === "any") return false;
      // A global by its name; a method only after a dot, so SDK Core's own `hasOwn` helper doesn't count.
      const pattern = name.startsWith("globalThis.") ? `\\b${last}\\b` : `\\.${last}\\s*\\(`;
      return new RegExp(pattern).test(mobile.code);
    });
    expect(used).toEqual([]);
  });

  test.each(["mobile", "web"] as const)("the %s file contains no eval( or new Function(", (target) => {
    const { code } = target === "mobile" ? mobile : web;
    expect(code).not.toMatch(/\beval\s*\(/);
    expect(code).not.toMatch(/new\s+Function\s*\(/);
  });
});

/**
 * Built-ins newer than ES2020, which the oldest engines the mobile SDKs support (iOS JavaScriptCore
 * before 15.4, Android WebView before 93) lack. The build's `es2020` target only lowers syntax; it adds
 * no polyfills, so a call to one of these would throw on those devices. The bare context removes them.
 */
const NEWER_THAN_ES2020 = [
  "Object.hasOwn",
  "Object.groupBy",
  "String.prototype.replaceAll",
  "String.prototype.at",
  "String.prototype.isWellFormed",
  "String.prototype.toWellFormed",
  "Array.prototype.at",
  "Array.prototype.findLast",
  "Array.prototype.findLastIndex",
  "Array.prototype.toSorted",
  "Array.prototype.toReversed",
  "Array.prototype.toSpliced",
  "Array.prototype.with",
  "Array.fromAsync",
  "Promise.any",
  "Promise.withResolvers",
  "Map.groupBy",
  "globalThis.AggregateError",
  "globalThis.WeakRef",
  "globalThis.FinalizationRegistry",
  "globalThis.structuredClone",
];

/**
 * A fake mobile shell around a bare `vm` context. The context holds only the runtime baseline: the
 * JS language up to ES2020 (a fresh V8 realm, so `Promise`, `JSON`, `Date`, `Math`, `Intl`, minus V8's
 * own extras and `NEWER_THAN_ES2020`) plus `setTimeout` and `clearTimeout`. Code generation from strings
 * is off, as under a CSP without `unsafe-eval`.
 */
const createBareContext = (): vm.Context => {
  const context = vm.createContext(
    { setTimeout, clearTimeout },
    { codeGeneration: { strings: false, wasm: false } }
  );
  // V8 gives every realm a `console` and `WebAssembly`; neither is in the baseline, and older iOS
  // JavaScriptCore has no `console`.
  vm.runInContext("delete globalThis.console; delete globalThis.WebAssembly;", context);
  vm.runInContext(NEWER_THAN_ES2020.map((name) => `delete ${name};`).join("\n"), context);
  return context;
};

const startInBareContext = (code: string) => {
  const context = createBareContext();
  vm.runInContext(code, context, { filename: "mobile.umd.cjs" });

  const sent: TToShell[] = [];
  const survey = makeSurvey({ id: "survey-1", questions: [{ id: "q1" }] });
  // A 6.3+ server: the Targeting list, then the survey in full when it shows (ADR 0072).
  const bodyFor = (url: string): string | null => {
    if (url.includes("/targeting")) return environmentBody(makeTargetingList({ surveys: [survey] }));
    if (url.includes("/surveys/survey-1")) return surveyBody(survey);
    return null;
  };
  // Like a real shell, it answers on a later turn, never from inside `send`.
  const host = {
    send: (json: string) => {
      const message = JSON.parse(json) as TToShell;
      sent.push(message);
      const body = message.type === "http.request" ? bodyFor(message.url) : null;
      if (message.type === "http.request" && body !== null) {
        setTimeout(() => {
          core.receive(
            JSON.stringify({ type: "http.response", id: message.id, status: 200, headers: {}, body })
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
  test("the bare engine has no built-in newer than ES2020", () => {
    const context = createBareContext();
    const present = NEWER_THAN_ES2020.filter(
      (name) => vm.runInContext(`typeof ${name}`, context) !== "undefined"
    );
    expect(present).toEqual([]);
  });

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
    expect(show).toMatchObject({
      props: { survey: { id: "survey-1", questions: [{ id: "q1" }] }, workspaceId: WORKSPACE_ID },
    });
    expect(
      sent.find((message) => message.type === "command.result" && message.id === "track-1")
    ).toMatchObject({
      ok: true,
    });
    core.receive(JSON.stringify({ type: "stop" }));
  });
});

describe("the mobile file's version", () => {
  test("mobile-build.json records the current mobile file", () => {
    const record = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "mobile-build.json"), "utf8")) as {
      version: string;
      sha256: string;
    };
    const { version } = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as {
      version: string;
    };

    const fix =
      "The mobile file changed. Run `pnpm --filter @formbricks/sdk-core build && pnpm --filter " +
      "@formbricks/sdk-core record-mobile-build`. Bump `version` in packages/sdk-core/package.json only " +
      "when releasing (patch = a fix, minor = a new optional message, major = a protocol bump).";
    expect({ version, sha256: mobile.sha256 }, fix).toEqual(record);
  });
});
