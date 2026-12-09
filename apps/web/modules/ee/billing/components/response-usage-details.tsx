"use client";

import { useTranslation } from "react-i18next";
import { getExtraResponses, getPricePerThousandExtraResponses } from "../lib/response-pricing-tiers";
import type { TResponseOverageDisplay } from "../lib/stripe-billing-catalog";

const formatCents = (cents: number, currency: string, locale: string) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);

interface ResponseUsageDetailsProps {
  readonly responseCount: number;
  readonly includedResponses: number;
  /** The plan's metered response price from Stripe. */
  readonly overage: TResponseOverageDisplay;
  readonly locale: string;
}

/**
 * Under the Responses bar of a plan with metered extra responses (Cloud Pro, product decision D3): the
 * responses included and extra this period, and what 1,000 extra responses cost, all read from Stripe.
 * Surveys keep collecting past the included responses.
 */
export const ResponseUsageDetails = ({
  responseCount,
  includedResponses,
  overage,
  locale,
}: ResponseUsageDetailsProps) => {
  const { t } = useTranslation();
  const pricePerThousand = getPricePerThousandExtraResponses(overage.tiers);

  const rows = [
    {
      label: t("workspace.settings.billing.responses_included_this_period"),
      value: includedResponses.toLocaleString(locale),
    },
    {
      label: t("workspace.settings.billing.responses_extra_this_period"),
      value: getExtraResponses(responseCount, includedResponses).toLocaleString(locale),
    },
    ...(pricePerThousand === null
      ? []
      : [
          {
            label: t("workspace.settings.billing.price_per_1000_extra_responses"),
            value: formatCents(pricePerThousand, overage.currency, locale),
          },
        ]),
  ];

  return (
    <dl className="grid gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-6">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-slate-500">{row.label}</dt>
          <dd className="text-slate-700 tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
};
