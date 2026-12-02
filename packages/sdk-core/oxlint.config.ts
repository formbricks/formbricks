import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import cspSafe from "@formbricks/config-oxlint/csp-safe";
import library from "@formbricks/config-oxlint/library";
import { defineConfig } from "oxlint";

// The runtime baseline (ENG-7623 #3): SDK Core may assume only the JS language (`Promise`, `JSON`,
// `Date`, `Math`, `Intl`) plus `setTimeout`/`clearTimeout`, in both builds. Everything else reaches it
// through the bridge. `src/mobile.boundary.test.ts` proves it at runtime; this catches it at the line.
const OUTSIDE_THE_BASELINE = "is outside the runtime baseline. Ask the shell through the bridge instead.";
const outsideTheBaseline = [
  "window",
  "self",
  "document",
  "navigator",
  "location",
  "localStorage",
  "sessionStorage",
  "fetch",
  "XMLHttpRequest",
  "URL",
  "URLSearchParams",
  "crypto",
  "console",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "TextEncoder",
  "TextDecoder",
  "eval",
  "Function",
].map((name) => ({ name, message: `\`${name}\` ${OUTSIDE_THE_BASELINE}` }));

export default defineConfig(
  denyWarnings(
    compose(library, cspSafe, {
      overrides: [
        {
          files: ["src/**/*.ts"],
          excludeFiles: ["**/*.test.ts", "src/tests/**", "src/**/tests/**"],
          rules: {
            "no-restricted-globals": ["error", ...outsideTheBaseline],
            "no-eval": "error",
            "no-new-func": "error",
          },
        },
        {
          files: ["**/*.test.ts"],
          rules: {
            // vitest assertions (`expect(obj.method).toHaveBeenCalled…`, `vi.mocked(obj.method)`)
            // reference methods without invoking them, so no `this` can go astray.
            "typescript/unbound-method": "off",
            // Vitest's asymmetric matchers (`expect.any`, `expect.stringContaining`) are typed `any`.
            "typescript/no-unsafe-assignment": "off",
          },
        },
      ],
    })
  )
);
