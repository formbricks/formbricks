// The part of jsdom's API the both-scripts test uses. The repo has no `@types/jsdom`, and vitest's own
// jsdom environment gives one page per file, while that test needs a fresh page per page load.
declare module "jsdom" {
  export interface ConstructorOptions {
    url?: string;
    runScripts?: "dangerously" | "outside-only";
    pretendToBeVisual?: boolean;
  }

  export class JSDOM {
    constructor(html?: string, options?: ConstructorOptions);
    readonly window: Window & typeof globalThis;
  }
}
