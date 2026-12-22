import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Whether the file runs in jsdom: every component test, and a `.test.ts` that asks for it in a pragma. */
const usesJsdom = ({ moduleId }: TestSpecification): boolean =>
  moduleId.endsWith(".tsx") || /@vitest-environment\s+jsdom/.test(readFileSync(moduleId, "utf8"));

/**
 * Keeps files with the same project and environment next to each other. A worker is shared only while the
 * next file in the queue needs the same of both, so a mixed queue restarts it every few files.
 */
export class ByEnvironmentSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // `--sequence.seed=<n>` alone gives a random order: Vitest drops `--sequence.shuffle.files` when the
    // config names a sequencer, and sets no seed of its own.
    const { seed } = this.ctx.config.sequence;
    const place = ({ moduleId }: TestSpecification) =>
      createHash("sha256").update(`${seed}:${moduleId}`).digest("hex");
    const sorted =
      seed === undefined
        ? await super.sort(files)
        : files.toSorted((a, b) => place(a).localeCompare(place(b)));

    const groups = Map.groupBy(sorted, (file) => `${file.project.name}:${usesJsdom(file)}`);
    return [...groups.values()].flat();
  }
}
