"use client";

import Link from "next/link";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/modules/ui/components/card";
import { type TExplainerPlayback, getExplainerPlayback, getUpsellAction } from "../lib/upsell";
import { FormbricksProLabel, UpsellAction, useUpsellViewed } from "./upsell-parts";

const ExplainerPlaybackContext = createContext<TExplainerPlayback>("final-frame");

/**
 * For the explainer passed to UpsellCard: "waiting" (show the first frame), "playing" (play once and
 * rest on the final frame) or "final-frame" (reduced motion: show only the final frame).
 */
export const useUpsellExplainerPlayback = (): TExplainerPlayback => useContext(ExplainerPlaybackContext);

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const subscribeToReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const getReducedMotion = () => window.matchMedia(REDUCED_MOTION_QUERY).matches;
const getServerReducedMotion = () => false;

const useExplainerPlayback = (hasExplainer: boolean) => {
  const ref = useRef<HTMLDivElement>(null);
  const [hasEnteredView, setHasEnteredView] = useState(false);
  const prefersReducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    getServerReducedMotion
  );

  useEffect(() => {
    const element = ref.current;
    if (!hasExplainer || !element) return;
    // Plays once: after the first time in view the observer is gone.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setHasEnteredView(true);
          observer.disconnect();
        }
      },
      { threshold: 0.5 }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasExplainer]);

  return { ref, playback: getExplainerPlayback({ prefersReducedMotion, hasEnteredView }) };
};

export interface UpsellCardProps {
  /** The feature on offer; its access must be "upsell". Sent with the upgrade events. */
  readonly feature: TFeature;
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  /** Only an Owner or Manager can buy: everyone else sees the card without the button. */
  readonly isOwnerOrManager: boolean;
  /** The outcome the feature brings. */
  readonly title: string;
  /** One line on what the feature does. */
  readonly description: string;
  /** "How it works", in three numbered steps. */
  readonly steps: readonly [string, string, string];
  /** The feature's docs page. */
  readonly learnMoreHref: string;
  /**
   * Optional short animation beside the steps. A client component that reads
   * `useUpsellExplainerPlayback()` to play once in view and show its final frame with reduced motion.
   */
  readonly explainer?: ReactNode;
}

/**
 * The full-page upsell (GLOSSARY "Upsell") for a feature whose access is "upsell": what it does, how it
 * works, and one button to the plan page. Never shown for "on" (show the page) or "hidden" (not found).
 */
export const UpsellCard = ({
  feature,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  title,
  description,
  steps,
  learnMoreHref,
  explainer,
}: UpsellCardProps) => {
  const { t } = useTranslation();
  useUpsellViewed(feature);
  const { ref, playback } = useExplainerPlayback(Boolean(explainer));
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });

  return (
    <section ref={ref} aria-labelledby={`upsell-card-${feature}-title`} className="mx-auto w-full max-w-3xl">
      <Card className="flex flex-col gap-6 p-8 shadow-sm">
        <CardHeader className="gap-3 space-y-0 p-0">
          <FormbricksProLabel />
          <CardTitle
            as="h2"
            id={`upsell-card-${feature}-title`}
            className="text-2xl leading-8 font-semibold tracking-normal text-slate-900">
            {title}
          </CardTitle>
          <CardDescription className="text-sm text-slate-600">{description}</CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-6 p-0 md:flex-row md:items-start">
          <div className="flex flex-1 flex-col gap-3">
            <h3 className="text-sm font-semibold text-slate-900">{t("common.how_it_works")}</h3>
            <ol className="flex flex-col gap-3">
              {steps.map((step, index) => (
                <li key={step} className="flex items-start gap-3 text-sm text-slate-700">
                  <span
                    aria-hidden="true"
                    className="flex size-6 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs font-medium text-slate-700">
                    {index + 1}
                  </span>
                  <span className="pt-0.5">{step}</span>
                </li>
              ))}
            </ol>
          </div>
          {explainer && (
            <div className="flex-1" data-explainer-playback={playback}>
              <ExplainerPlaybackContext.Provider value={playback}>
                {explainer}
              </ExplainerPlaybackContext.Provider>
            </div>
          )}
        </CardContent>

        <div className="flex flex-wrap items-center gap-4">
          <UpsellAction action={action} feature={feature} />
          <Link
            href={learnMoreHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline">
            {t("common.learn_more")}
          </Link>
        </div>
      </Card>
    </section>
  );
};
