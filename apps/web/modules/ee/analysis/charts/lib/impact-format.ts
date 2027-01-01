import { withMinusSign } from "./measure-format";

/** The points a Topic moves a score by, always signed and to one decimal: "+4.2", "−7.3", and "0.0" for neither. */
export const formatImpact = (impact: number, locale: string): string =>
  withMinusSign(
    new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
      signDisplay: "exceptZero",
    }).format(impact)
  );
