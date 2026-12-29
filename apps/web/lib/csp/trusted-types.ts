type TStringPolicy = Record<"createHTML" | "createScript", (value: string) => unknown>;

// TypeScript's DOM library does not know Trusted Types yet.
interface TTrustedTypesWindow {
  trustedTypes?: { createPolicy: (name: string, rules: TStringPolicy) => TStringPolicy };
}

/**
 * Vouches for strings on their way to a script or HTML sink that the Trusted Types default policy
 * (`bootstrap-script.ts`) refuses, for the few places that need one: our own code, or markup that is only
 * parsed, or was sanitized just before.
 *
 * Each caller names its own policy, so a search for the name finds everything vouched for under it. In a
 * browser without Trusted Types the string comes back as it is.
 */
export const createTrustPolicy = (name: string) => {
  let policy: TStringPolicy | undefined;
  const getPolicy = (): TStringPolicy | undefined =>
    (policy ??= (globalThis.window as TTrustedTypesWindow | undefined)?.trustedTypes?.createPolicy(name, {
      createHTML: (value: string) => value,
      createScript: (value: string) => value,
    }));

  return {
    // The DOM and React types only know strings here; the browser takes the trusted object as it is.
    html: (value: string): string => (getPolicy()?.createHTML(value) ?? value) as string,
    script: (value: string): string => (getPolicy()?.createScript(value) ?? value) as string,
  };
};
