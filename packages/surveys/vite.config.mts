import preact from "@preact/preset-vite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { visualizer } from "rollup-plugin-visualizer";
import { type Plugin, build, loadEnv } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";
import { FIXTURE_DIR_EXCLUDE } from "@formbricks/config-oxlint/fixture-dirs";
import { ON_DEMAND_DATE_FNS_LOCALE_KEYS } from "../survey-ui/src/lib/date-fns-locale-keys";
import { copyCompiledAssetsPlugin } from "../vite-plugins/copy-compiled-assets";
import { forbidBundledPackagePlugin } from "../vite-plugins/forbid-bundled-package";
import { UMD_WITHOUT_AMD_OUTPUT } from "../vite-plugins/umd-without-amd";

// Stubs the @formbricks/survey-ui/styles?inline import during vitest runs so that
// tests do not require packages/survey-ui to be built first. The plugin only
// activates when VITEST is set, leaving production builds untouched.
const stubSurveyUiStylesForVitest = (): Plugin => {
  const stubId = "\0virtual:survey-ui-styles-stub";
  return {
    name: "formbricks:stub-survey-ui-styles-in-tests",
    enforce: "pre",
    apply() {
      return process.env.VITEST === "true";
    },
    resolveId(source) {
      if (source === "@formbricks/survey-ui/styles?inline") {
        return stubId;
      }
      return null;
    },
    load(id) {
      if (id === stubId) {
        return 'export default "";';
      }
      return null;
    },
  };
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const localesDir = resolve(__dirname, "locales");
const fontsDir = resolve(__dirname, "assets/fonts");

/**
 * Code-unit order, deliberately not `localeCompare`.
 *
 * This orders the input to a content hash, and `localeCompare` resolves its collation from the host's
 * locale and ICU data — so the same locale files could hash differently on another machine and bust the
 * CDN cache for no reason. Mirrors the helpers of the same name under `apps/web`, which a build config
 * in another workspace cannot import.
 */
const byCodeUnit = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

/**
 * Content hash of the files in `dir` that `include` accepts: each file's name, then its bytes, in
 * code-unit order. Both `/js/*` hashes below are this one function, so they cannot drift apart.
 */
const computeDirHash = (dir: string, include: (name: string) => boolean): string => {
  const hash = createHash("sha256");
  const files = readdirSync(dir).filter(include);
  files.sort(byCodeUnit);
  for (const file of files) {
    hash.update(file);
    hash.update(readFileSync(resolve(dir, file)));
  }
  return hash.digest("hex").slice(0, 12);
};

/**
 * Content hash of every shipped locale, injected as `__FB_LOCALES_HASH__` and appended to each
 * on-demand locale fetch as `?v=`. `/js/*` is served with a 30-day `s-maxage`, so without a token that
 * moves with the strings a fresh bundle could be handed a month-old bundle of them; with one, the URL
 * changes only when a translation actually does.
 */
const computeLocalesHash = (): string => computeDirHash(localesDir, (name) => name.endsWith(".json"));

/**
 * Content hash of the shipped font files, injected as `__FB_FONTS_HASH__` and appended to the on-demand
 * font fetch as `?v=`, for the same reason as the locales hash: `/js/*` is cached for 30 days.
 */
const computeFontsHash = (): string => computeDirHash(fontsDir, (name) => name.endsWith(".woff2"));

const dateFnsLocalesOutDir = resolve(__dirname, "../../apps/web/public/js/date-fns-locales");

/**
 * Builds each non-English date-fns locale into `apps/web/public/js/date-fns-locales/<key>.js`, an ES
 * module whose default export is the locale, for `loadDateFnsLocale` to import on demand (ENG-7994).
 * Only `enUS` stays in the bundle. Runs before the bundle build, which hashes the result (below).
 *
 * One build per locale, so each file is self-contained: a shared chunk would be a second URL, and a
 * locale file cached under an old `?v=` could then point at a chunk a newer build no longer ships. The
 * directory is replaced, like the locale JSON, so a dropped locale does not outlive its build; it is
 * declared in turbo.json beside them.
 */
const buildDateFnsLocales = async (): Promise<void> => {
  const entryId = "\0virtual:date-fns-locale-entry";
  const buildLocale = (key: string) =>
    build({
      configFile: false,
      logLevel: "warn",
      plugins: [
        {
          name: "formbricks:date-fns-locale-entry",
          resolveId: (source) => (source === entryId ? entryId : null),
          load: (id) => (id === entryId ? `export { ${key} as default } from "date-fns/locale";` : null),
        },
      ],
      build: {
        outDir: dateFnsLocalesOutDir,
        emptyOutDir: false,
        copyPublicDir: false,
        modulePreload: false,
        rollupOptions: {
          input: { [key]: entryId },
          preserveEntrySignatures: "strict",
          output: { format: "es", entryFileNames: "[name].js" },
        },
      },
    });

  await rm(dateFnsLocalesOutDir, { recursive: true, force: true });
  await Promise.all(ON_DEMAND_DATE_FNS_LOCALE_KEYS.map(buildLocale));
};

/**
 * Content hash of the built date-fns locale files, injected as `__FB_DATE_FNS_LOCALES_HASH__` and
 * appended to each import as `?v=`, so a new bundle never imports a month-old cached file: whatever
 * changes them (date-fns, the build tooling, the entry), the URL moves with their bytes.
 */
const computeDateFnsLocalesHash = (): string =>
  computeDirHash(dateFnsLocalesOutDir, (name) => name.endsWith(".js"));

const config = async ({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  // Check if we're building the UMD bundle (separate build step)
  const isUmdBuild = process.env.BUILD_UMD === "true";

  // The UMD bundle is the one served from /js, so its build publishes the date-fns locales it imports.
  // Other builds and the tests never import them, and get a placeholder token.
  const publishesDateFnsLocales = command === "build" && isUmdBuild;
  if (publishesDateFnsLocales) await buildDateFnsLocales();

  // Shared configuration
  const sharedConfig = {
    resolve: {
      alias: {
        // Alias React to Preact for survey-ui components
        react: "preact/compat",
        "react-dom": "preact/compat",
        "react/jsx-runtime": "preact/jsx-runtime",
      },
    },
    define: {
      "process.env.NODE_ENV": JSON.stringify(mode),
      __FB_LOCALES_HASH__: JSON.stringify(computeLocalesHash()),
      __FB_FONTS_HASH__: JSON.stringify(computeFontsHash()),
      __FB_DATE_FNS_LOCALES_HASH__: JSON.stringify(
        publishesDateFnsLocales ? computeDateFnsLocalesHash() : "dev"
      ),
    },
    plugins: [
      preact(),
      tsconfigPaths(),
      // Every respondent downloads this bundle, and zod made up an eighth of it (ENG-7995).
      forbidBundledPackagePlugin(
        "zod",
        "The survey renderer ships without zod: import the value from a zod-free module of @formbricks/types, or move it into one."
      ),
    ],
  };

  if (isUmdBuild) {
    // UMD build for browser script tag usage (main entry only)
    return defineConfig({
      ...sharedConfig,
      build: {
        emptyOutDir: false,
        lib: {
          entry: resolve(__dirname, "src/umd.ts"),
          name: "formbricksSurveys",
          formats: ["umd"],
          fileName: () => "index.umd.cjs",
        },
        rollupOptions: {
          external: ["node-html-parser"],
          output: UMD_WITHOUT_AMD_OUTPUT,
        },
        outDir: "dist",
      },
      plugins: [
        ...sharedConfig.plugins,
        copyCompiledAssetsPlugin({
          filename: "surveys",
          distDir: resolve(__dirname, "dist"),
          localesDir,
          fontsDir,
        }),
      ],
    });
  }

  // Main ESM build with multiple entry points
  return defineConfig({
    ...sharedConfig,
    test: {
      setupFiles: ["./vitestSetup.ts"],
      // Lint tests write throwaway `*.test.ts` fixtures here (@formbricks/config-oxlint/fixture-dirs).
      exclude: ["dist/**", "node_modules/**", FIXTURE_DIR_EXCLUDE],
      env: env,
      // Environment selection (ENG-1680): Vitest 4 removed `environmentMatchGlobs`, so environments
      // are assigned via projects. *.test.tsx (component tests) run in happy-dom automatically;
      // *.test.ts default to node — the few DOM-dependent .ts tests keep their per-file
      // `@vitest-environment happy-dom` pragma.
      projects: [
        {
          extends: true,
          test: {
            name: "surveys-unit",
            environment: "node",
            include: ["**/*.test.ts"],
            exclude: ["dist/**", "node_modules/**"],
          },
        },
        {
          extends: true,
          test: {
            name: "surveys-components",
            environment: "happy-dom",
            include: ["**/*.test.tsx"],
            exclude: ["dist/**", "node_modules/**"],
            // Component tests render the real survey-ui controls, whose React dependencies (Radix,
            // react-day-picker, floating-ui, auto-animate, …) import `react` from node_modules.
            // Externalized, they would bypass the preact/compat alias above and call hooks on a
            // second, uninitialised React, so every dependency goes through Vite's resolver here.
            server: { deps: { inline: true } },
          },
        },
      ],
      coverage: {
        provider: "v8",
        reporter: ["text", "html", "lcov"],
        reportsDirectory: "./coverage",
        // Every source `.ts` Sonar measures in this package, not only `src/lib`: the survey runtime hooks
        // under `src/components` are plain `.ts` and would otherwise read as uncovered. Mirrors
        // `sonar.coverage.exclusions` in sonar-project.properties for what stays out.
        include: ["src/**/*.ts"],
        exclude: [
          "**/*.tsx",
          "**/*.test.*",
          "**/*.d.ts",
          "**/__fixtures__/**",
          "**/__mocks__/**",
          "src/types/**",
          "**/types.ts",
          "**/constants.ts",
          "src/index.ts",
        ],
      },
    },
    build: {
      emptyOutDir: false,
      lib: {
        entry: {
          index: resolve(__dirname, "src/index.ts"),
          validation: resolve(__dirname, "src/validation.ts"),
        },
        formats: ["es"],
      },
      rollupOptions: {
        // Externalize node-html-parser to keep bundle size small (~53KB)
        // It's pulled in via @formbricks/types but not used in browser runtime
        external: ["node-html-parser"],
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "assets/[name]-[hash].js",
        },
      },
      outDir: "dist",
    },
    plugins: [
      ...sharedConfig.plugins,
      stubSurveyUiStylesForVitest(),
      copyCompiledAssetsPlugin({
        filename: "surveys",
        distDir: resolve(__dirname, "dist"),
        localesDir,
        fontsDir,
      }),
      process.env.ANALYZE === "true" &&
        visualizer({
          filename: resolve(__dirname, "stats.html"),
          open: false,
          gzipSize: true,
          brotliSize: true,
        }),
    ],
  });
};

export default config;
