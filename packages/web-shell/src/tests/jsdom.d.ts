// The part of jsdom's API the both-scripts and install-snippet tests use. The repo has no `@types/jsdom`,
// and vitest's own jsdom environment gives one page per file, while those tests need a fresh page per page
// load.
declare module "jsdom" {
  /** An undici interceptor, built with {@link requestInterceptor}. */
  export type Interceptor = (dispatch: unknown) => unknown;

  export interface ConstructorOptions {
    url?: string;
    runScripts?: "dangerously" | "outside-only";
    pretendToBeVisual?: boolean;
    /** Opts in to loading subresources such as `<script src>`, through the given interceptors first. */
    resources?: "usable" | { interceptors?: Interceptor[] };
    virtualConsole?: VirtualConsole;
    beforeParse?: (window: Window & typeof globalThis) => void;
  }

  export class JSDOM {
    constructor(html?: string, options?: ConstructorOptions);
    readonly window: Window & typeof globalThis;
  }

  export class VirtualConsole {
    on(event: "jsdomError", listener: (error: Error & { type?: string }) => void): this;
  }

  /** Answers a subresource request with the returned `Response`, or lets it through on `undefined`. */
  export function requestInterceptor(
    handler: (request: Request) => Response | undefined | Promise<Response | undefined>
  ): Interceptor;
}
