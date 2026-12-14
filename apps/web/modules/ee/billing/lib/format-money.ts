// Client-safe: the billing page's one way to show a Stripe amount.

/**
 * A Stripe amount in the currency's minor unit (cents), shown in the user's locale. A whole amount
 * drops its cents ("$49"); one with cents keeps two digits ("€12.50").
 */
export const formatCents = (cents: number, currency: string, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
