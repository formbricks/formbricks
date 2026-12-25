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
import { Badge } from "@/modules/ui/components/badge";
import { Card, CardDescription, CardTitle } from "@/modules/ui/components/card";
import { type TExplainerPlayback, getExplainerPlayback, getUpsellAction } from "../lib/upsell";
import { ProBadge, UpsellAction, useUpsellViewed } from "./upsell-parts";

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
    if (!hasExplainer || !element) return undefined;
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
  /**
   * Optional picture of the page with the feature on, filled with sample data: shown under the card,
   * faded and labelled "Sample data", inert so nothing in it can be clicked or focused.
   */
  readonly preview?: ReactNode;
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
  preview,
}: UpsellCardProps) => {
  const { t } = useTranslation();
  useUpsellViewed(feature);
  const { ref, playback } = useExplainerPlayback(Boolean(explainer));
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });

  return (
    <section
      ref={ref}
      aria-labelledby={`upsell-card-${feature}-title`}
      className="flex w-full flex-col gap-6">
      <Card className="grid gap-8 p-8 shadow-sm md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="flex flex-col items-start gap-3">
          <ProBadge />
          <CardTitle
            as="h2"
            id={`upsell-card-${feature}-title`}
            className="text-2xl leading-8 font-semibold tracking-normal text-slate-900">
            {title}
          </CardTitle>
          <CardDescription className="text-sm leading-6 text-slate-600">{description}</CardDescription>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <UpsellAction action={action} feature={feature} />
            <Link
              href={learnMoreHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline">
              {t("common.learn_more")}
            </Link>
          </div>
        </div>

        <div className="flex flex-col gap-3 md:border-l md:border-slate-100 md:pl-8">
          <h3 className="text-sm font-semibold text-slate-900">{t("common.how_it_works")}</h3>
          <ol className="flex flex-col gap-3">
            {steps.map((step, index) => (
              <li key={step} className="flex items-start gap-3 text-sm text-slate-700">
                <span
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-xs font-medium text-slate-700">
                  {index + 1}
                </span>
                <span className="pt-0.5">{step}</span>
              </li>
            ))}
          </ol>
          {explainer && (
            <div data-explainer-playback={playback}>
              <ExplainerPlaybackContext.Provider value={playback}>
                {explainer}
              </ExplainerPlaybackContext.Provider>
            </div>
          )}
        </div>
      </Card>

      {preview && (
        <div className="relative">
          <div className="mb-2 flex justify-end">
            <Badge type="gray" size="normal" text={t("common.sample_data")} />
          </div>
          {/* A picture of the page, not the page: nothing in it can be reached or clicked. */}
          <div inert className="pointer-events-none opacity-60 select-none">
            {preview}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-b from-transparent to-slate-50"
          />
        </div>
      )}
    </section>
  );
};
