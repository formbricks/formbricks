#!/usr/bin/env node
/**
 * Post-build guard for the standalone stylesheet (dist/survey-ui.css).
 *
 * The scoping PostCSS plugins (packages/vite-plugins/postcss-scope-fbjs.cjs) match
 * Tailwind's CURRENT emission shapes exactly (`@layer properties`, bare `:root` /
 * `:host` selectors). Their unit tests feed a frozen fixture, so a future Tailwind
 * upgrade that changes the emitted shape (e.g. `:root:where(...)`) would slip past
 * the plugins AND the tests. This script asserts against the real build artifact
 * instead: if any forbidden global pattern survives into dist/survey-ui.css, the
 * build fails — a dependency bump cannot silently reintroduce host-page pollution.
 *
 * It also asserts the other way round: that utilities the components depend on were actually
 * emitted. Both checks are about the real artifact, which is the only place either can be seen.
 *
 * Run automatically after `vite build` (see the package build script).
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const cssPath = resolve(import.meta.dirname, "../dist/survey-ui.css");

let css;
try {
  css = readFileSync(cssPath, "utf8");
} catch {
  console.error(`[assert-scoped-css] ${cssPath} not found — run after vite build.`);
  process.exit(1);
}

// Forbidden global patterns. Selector checks look for :root/:host used as the start
// of a selector (optionally inside :where/:is or with chained pseudo-classes) rather
// than requiring an exact bare match, so shape changes like `:root:where(...)` are
// still caught. `#fbjs :root`-style descendants cannot occur (html can't nest), so
// any occurrence outside a #fbjs-prefixed selector is a leak.
const violations = [];

if (css.includes("@layer properties")) {
  violations.push("`@layer properties` block (Tailwind property registrations leak to the host page)");
}

if (/@property\s+--tw-/.test(css)) {
  violations.push("`@property --tw-*` registration (global custom-property registration)");
}

// Any :root/:host token not immediately preceded by a #fbjs scope on the same
// compound selector. We scan selector preludes only (text before `{`, split on `}`).
const globalSelector = /(^|[,\s>+~(])(:root|:host)(?![\w-])/;
for (const chunk of css.split("}")) {
  const braceIndex = chunk.indexOf("{");
  if (braceIndex === -1) continue;
  const prelude = chunk.slice(0, braceIndex);
  for (const selector of prelude.split(",")) {
    if (globalSelector.test(selector) && !selector.includes("#fbjs")) {
      violations.push(`unscoped selector: \`${selector.trim().slice(0, 80)}\``);
    }
  }
}

// Utilities the components depend on, asserted in BOTH built artifacts.
//
// Tailwind finds classes by scanning source text, so one that only ever exists as a string literal
// in a .ts file is invisible to every test (`packages/surveys` even stubs this stylesheet to "" in
// vitest). The stylesheet alone is not enough of a check: this package's `@config` bridge scans
// `src/**`, unit tests included, so a test that merely mentions the class keeps it in the CSS after
// the component has stopped emitting it. Requiring the literal in the shipped JS too closes that:
// interpolating it (`dark:text-${tone}`) or moving it out of this package fails the JS check, and a
// Tailwind upgrade that stops emitting it fails the CSS check.
const requiredUtilities = [
  {
    className: "dark:text-slate-900",
    reason: "smiley rating line-art ink on its own fill in dark mode (ENG-3937)",
    declaredIn: "src/lib/smiley-colors.ts",
  },
  {
    className: "max-sm:[font-size:max(16px,var(--fb-input-font-size))]",
    reason: "phones never go below 16px in a text field, so iOS Safari does not zoom on focus (ENG-7424)",
    declaredIn: "src/components/general/input.tsx and textarea.tsx",
  },
  {
    className: "max-sm:text-[16px]",
    reason:
      "the dropdown search field stays at 16px on phones, so iOS Safari does not zoom on focus (ENG-7424)",
    declaredIn: "src/components/general/dropdown-search.tsx",
  },
];

// Tailwind backslash-escapes every character outside [A-Za-z0-9_-] (`:`, `[`, `(`, `,`, ...) when it
// writes the class into a selector.
const escapeClass = (className) => className.replaceAll(/[^\w-]/g, (char) => `\\${char}`);

const jsPath = resolve(import.meta.dirname, "../dist");
const js = readdirSync(jsPath, { recursive: true })
  .filter((file) => typeof file === "string" && file.endsWith(".js"))
  .map((file) => readFileSync(resolve(jsPath, file), "utf8"))
  .join("\n");

const missing = [];

for (const utility of requiredUtilities) {
  if (!css.includes(escapeClass(utility.className))) {
    missing.push(
      `\`${utility.className}\` missing from the stylesheet — ${utility.reason}. Tailwind no longer sees the literal in ${utility.declaredIn}; keep it a complete, unsplit string inside the @source globs in src/styles/globals.css.`
    );
  }
  if (!js.includes(utility.className)) {
    missing.push(
      `\`${utility.className}\` missing from the built JS — ${utility.reason}. ${utility.declaredIn} no longer ships it as one literal, so whatever the stylesheet still contains is not what the component applies.`
    );
  }
}

if (violations.length > 0 || missing.length > 0) {
  if (violations.length > 0) {
    console.error("[assert-scoped-css] dist/survey-ui.css leaks global styles to the host page:");
    for (const violation of violations) console.error(`  - ${violation}`);
    console.error(
      "[assert-scoped-css] The postcss-scope-fbjs plugins no longer match Tailwind's output shape — update packages/vite-plugins/postcss-scope-fbjs.cjs."
    );
  }
  if (missing.length > 0) {
    console.error("[assert-scoped-css] the build is missing utilities the components depend on:");
    for (const utility of missing) console.error(`  - ${utility}`);
  }
  process.exit(1);
}

console.log(
  "[assert-scoped-css] dist/survey-ui.css is fully #fbjs-scoped and carries the utilities the components need ✔"
);
