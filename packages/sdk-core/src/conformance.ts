/**
 * The conformance build (`dist/conformance.umd.cjs`, global `formbricksSdkCore`): a fake SDK Core that
 * speaks the real bridge but runs scripted checks against the shell instead of targeting surveys. Shells
 * load it exactly like the mobile build. The protocol their test harness follows is in
 * `src/conformance/README.md`.
 */
export { createSdkCore } from "@/conformance/core";
export { PROTOCOL } from "@/bridge/types";
export type { THost, TSdkCore } from "@/bridge/types";
