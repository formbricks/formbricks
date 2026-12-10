/** SDK Core's own semver, from `package.json` (set by the build); a major is a protocol bump. */
declare const __SDK_CORE_VERSION__: string;

export const SDK_CORE_VERSION: string = __SDK_CORE_VERSION__;
