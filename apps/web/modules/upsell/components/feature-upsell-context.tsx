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
  readonly children?: ReactNode;
}) => <FeatureUpsellContext.Provider value={value}>{children}</FeatureUpsellContext.Provider>;

/**
 * The nearest provider's context. Throws outside one: a control that needs the access to decide what
 * to show must never silently treat a missing provider as "no upsell".
 */
export const useFeatureUpsellContext = (): TFeatureUpsellContext => {
  const context = useContext(FeatureUpsellContext);
  if (!context) {
    throw new Error("useFeatureUpsellContext must be used within a FeatureUpsellProvider");
  }
  return context;
};

/** The feature's access from the nearest provider. Throws outside one. */
export const useFeatureAccess = (feature: TFeature): TFeatureAccess =>
  useFeatureUpsellContext().featureAccess[feature];

/**
 * Like `useFeatureAccess`, but `undefined` outside a provider. Only for controls shared beyond the
 * surfaces that mount one, such as the rich-text toolbar, which also renders in places with no plan.
 */
export const useOptionalFeatureAccess = (feature: TFeature): TFeatureAccess | undefined =>
  useContext(FeatureUpsellContext)?.featureAccess[feature];

/**
 * The inline upsell for one setting, read from the nearest `FeatureUpsellProvider`. Renders only while
 * the feature's access is "upsell": "on" and "hidden" show nothing here (ADR 0100).
 */
export const FeatureUpsellInline = ({
  feature,
  description,
  title,
  variant,
}: {
  readonly feature: TFeature;
  readonly description: string;
  /** The setting's own name: shows it switched off beside the badge (see UpsellInline). */
  readonly title?: string;
  /** See UpsellInline: "footer" under a picture that already carries the badge. */
  readonly variant?: "row" | "footer";
}) => {
  const context = useFeatureUpsellContext();
  if (context.featureAccess[feature] !== "upsell") return null;

  return (
    <UpsellInline
      feature={feature}
      organizationId={context.organizationId}
      isFormbricksCloud={context.isFormbricksCloud}
      isOwnerOrManager={context.isOwnerOrManager}
      description={description}
      title={title}
      variant={variant}
    />
  );
};
