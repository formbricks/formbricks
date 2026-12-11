import type { TUserLocale } from "@formbricks/types/user";
import { AVAILABLE_LOCALES } from "@/lib/constants";

/**
 * The locales to read the sheet's Type cells in, likeliest first, never empty: the ones it names that are
 * ours (the file is untrusted), the importer's first among them, since teams export and import in their
 * own. A sheet naming none of ours, such as a 6.2 export whose headers were changed (ENG-7065), is read
 * in the importer's.
 */
export const toExportLocales = (named: readonly string[], userLocale: TUserLocale): TUserLocale[] => {
  const ours = AVAILABLE_LOCALES.filter((available) => named.includes(available));
  if (ours.length === 0) return [userLocale];
  return ours.includes(userLocale) ? [userLocale, ...ours.filter((locale) => locale !== userLocale)] : ours;
};
