import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Content hash of the survey renderer (`packages/surveys/dist/index.umd.cjs`), inlined as
 * `__FB_SURVEY_RENDERER_HASH__` and sent as the renderer URL's `?v=`. `/js/*` is cached for 30 days at
 * the CDN, so without it a new SDK could run a month-old renderer. A production build without the
 * renderer fails rather than ship an unversioned URL.
 *
 * `packageName` is the package whose build needs the hash; the error tells how to build it through
 * Turbo, whose `<package>#build` → `@formbricks/surveys#build` edge builds the renderer first.
 */
export const computeSurveyRendererHash = ({
  rendererPath,
  packageName,
}: {
  rendererPath: string;
  packageName: string;
}): string => {
  let renderer: Buffer;
  try {
    renderer = readFileSync(rendererPath);
  } catch (error) {
    throw new Error(
      `The survey renderer ${rendererPath} is missing, so its hash cannot be inlined. ` +
        `Build through Turbo (\`pnpm build --filter=${packageName}\`), which builds it first.`,
      { cause: error }
    );
  }
  return createHash("sha256").update(renderer).digest("hex").slice(0, 12);
};
