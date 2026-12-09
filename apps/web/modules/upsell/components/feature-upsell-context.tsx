"use client";

import { type ReactNode, createContext, useContext } from "react";
import type {
  TFeature,
  TFeatureAccess,
  TFeatureAccessMap,
} from "@/modules/entitlements/lib/feature-access-types";
import { UpsellInline } from "./upsell-inline";

/**
 * What a deep editor control needs to make its upsell without threading props through every form:
 * the organization's access map (worked out once on the server) and who is looking.
 */
export interface TFeatureUpsellContext {
  readonly featureAccess: TFeatureAccessMap;
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  readonly isOwnerOrManager: boolean;
}

const FeatureUpsellContext = createContext<TFeatureUpsellContext | null>(null);

export const FeatureUpsellProvider = ({
  value,
  children,
}: {
  readonly value: TFeatureUpsellContext;
  readonly children: ReactNode;
}) => <FeatureUpsellContext.Provider value={value}>{children}</FeatureUpsellContext.Provider>;

/** The feature's access from the nearest provider; `undefined` outside one. */
export const useFeatureAccess = (feature: TFeature): TFeatureAccess | undefined =>
  useContext(FeatureUpsellContext)?.featureAccess[feature];

/**
 * The inline upsell for one setting, read from the nearest `FeatureUpsellProvider`. Renders only while
 * the feature's access is "upsell": "on" and "hidden" show nothing here (ADR 0070), and so does a
 * control rendered outside a provider (a template preview).
 */
export const FeatureUpsellInline = ({
  feature,
  description,
}: {
  readonly feature: TFeature;
  readonly description: string;
}) => {
  const context = useContext(FeatureUpsellContext);
  if (context?.featureAccess[feature] !== "upsell") return null;

  return (
    <UpsellInline
      feature={feature}
      organizationId={context.organizationId}
      isFormbricksCloud={context.isFormbricksCloud}
      isOwnerOrManager={context.isOwnerOrManager}
      description={description}
    />
  );
};
