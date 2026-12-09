// Client-safe: imports only the client-safe access types.
import type { TFeature, TFeatureAccessMap } from "./feature-access-types";

/**
 * The rows of the module list a contract sees on the License page and on Billing (GLOSSARY "Contract",
 * "Module"). The Experience Suite base comes first, then each module that is sold on its own.
 */
export const MODULE_LIST = [
  {
    module: "experience-suite-base",
    features: ["rbac", "audit-logs", "data-retention", "quota-management"],
  },
  { module: "unify-feedback", features: ["feedback-directories"] },
  { module: "dashboards", features: ["dashboards"] },
  { module: "workflows", features: ["workflows"] },
  { module: "creatives", features: ["creatives"] },
] as const satisfies readonly { module: string; features: readonly TFeature[] }[];

export type TModuleListModule = (typeof MODULE_LIST)[number]["module"];

export type TModuleListRow = {
  module: TModuleListModule;
  /** Included when every feature of the row is On; Not included otherwise. */
  included: boolean;
};

export const getModuleListRows = (featureAccess: TFeatureAccessMap): TModuleListRow[] =>
  MODULE_LIST.map(({ module, features }) => ({
    module,
    included: features.every((feature) => featureAccess[feature] === "on"),
  }));
