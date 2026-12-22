/** Where there is no rate (nothing opened), as the Summary page's cards show an empty value. */
export const NO_RATE = "-";

export const formatStatsCount = (count: number, locale: string): string =>
  new Intl.NumberFormat(locale).format(count);

/** A rate or share given as a percentage (37.5 for 37.5%), shown to one decimal in the viewer's language. */
export const formatStatsRate = (percentage: number | null, locale: string): string =>
  percentage === null
    ? NO_RATE
    : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(percentage / 100);
