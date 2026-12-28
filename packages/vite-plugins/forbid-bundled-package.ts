import type { Plugin } from "vite";

/** Whether a module id is a file of `packageName`, in any `node_modules` folder of its path. */
const isFileOf = (packageName: string, moduleId: string): boolean =>
  moduleId.replaceAll("\\", "/").includes(`/node_modules/${packageName}/`);

/**
 * Fails the build when code of `packageName` ends up in the output, naming the modules that brought it in.
 *
 * It reads what Rollup rendered, not what the source imports, so a type-only import or one that is
 * tree-shaken away passes, and a value import through any number of other modules does not.
 */
export const forbidBundledPackagePlugin = (packageName: string, hint: string): Plugin => ({
  name: `formbricks:forbid-bundled-${packageName}`,
  apply: "build",
  generateBundle(_options, bundle) {
    const rendered = Object.entries(bundle).flatMap(([fileName, output]) =>
      output.type === "chunk"
        ? Object.entries(output.modules)
            .filter(([, module]) => module.renderedLength > 0)
            .map(([id]) => ({ fileName, id }))
        : []
    );
    const forbidden = rendered.filter(({ id }) => isFileOf(packageName, id));
    if (forbidden.length === 0) return;

    // Over every chunk: a dynamic import puts the package in another chunk than the module importing it.
    const importers = rendered
      .map(({ id }) => id)
      .filter((id) => {
        if (isFileOf(packageName, id)) return false;
        const info = this.getModuleInfo(id);
        return [...(info?.importedIds ?? []), ...(info?.dynamicallyImportedIds ?? [])].some((importedId) =>
          isFileOf(packageName, importedId)
        );
      });
    const files = [...new Set(forbidden.map(({ fileName }) => fileName))].join(", ");
    this.error(`${packageName} is bundled into ${files}, through:\n  ${importers.join("\n  ")}\n${hint}`);
  },
});
