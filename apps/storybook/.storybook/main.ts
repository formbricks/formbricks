import type { StorybookConfig } from "@storybook/react-vite";
import { createRequire } from "module";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import type { Alias, AliasOptions } from "vite";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * This function is used to resolve the absolute path of a package.
 * It is needed in projects that use Yarn PnP or are set up within a monorepo.
 */
function getAbsolutePath(value: string): string {
  return dirname(require.resolve(join(value, "package.json")));
}

// `Array.isArray` narrows to a mutable array, so it leaves the readonly array form in the object branch.
const isAliasList = (alias: AliasOptions | undefined): alias is readonly Alias[] => Array.isArray(alias);

const config: StorybookConfig = {
  stories: ["../src/**/*.mdx", "../../../packages/survey-ui/src/**/*.stories.@(js|jsx|mjs|ts|tsx)"],
  // The Signature story loads its typed-signature font from the path the real app serves it at.
  staticDirs: [{ from: "../../../packages/surveys/assets/fonts", to: "/js/fonts" }],
  addons: [
    getAbsolutePath("@storybook/addon-onboarding"),
    getAbsolutePath("@storybook/addon-links"),
    getAbsolutePath("@chromatic-com/storybook"),
    getAbsolutePath("@storybook/addon-a11y"),
    getAbsolutePath("@storybook/addon-docs"),
  ],
  framework: {
    name: getAbsolutePath("@storybook/react-vite"),
    options: {},
  },
  viteFinal(viteConfig) {
    const surveyUiPath = resolve(__dirname, "../../../packages/survey-ui/src");
    const rootPath = resolve(__dirname, "../../../");

    // Configure server to allow files from outside the storybook directory
    viteConfig.server ??= {};
    viteConfig.server.fs = {
      ...viteConfig.server.fs,
      allow: [...(viteConfig.server.fs?.allow ?? []), rootPath],
    };

    // Configure simple alias resolution
    // Vite takes aliases as an object or as an array of `{ find, replacement }`; spreading the array
    // form into an object would key its entries by index and lose them.
    viteConfig.resolve ??= {};
    const { alias } = viteConfig.resolve;
    viteConfig.resolve.alias = isAliasList(alias)
      ? [...alias, { find: "@", replacement: surveyUiPath }]
      : { ...alias, "@": surveyUiPath };

    return viteConfig;
  },
};
export default config;
