import { TUserLocale } from "@formbricks/types/user";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { getUserLocale } from "@/lib/user/service";
import { findMatchingLocale } from "@/lib/utils/locale";

export const getLocale = async (): Promise<TUserLocale> => {
  // Imported here, not at the top: the session module imports auth.ts, and this module is reached from code
  // auth.ts itself imports (the mailer behind its hooks), so a static import closes a cycle through auth.ts.
  // Loaded from the wrong end, that cycle leaves auth.ts reading exports before they exist, and a production
  // build answers 500 on every /api/auth request. Guarded by modules/auth/lib/auth-import-cycle.test.ts.
  const { getSession } = await import("@/modules/auth/lib/session");
  const session = await getSession();
  let locale: TUserLocale | undefined;
  if (session?.user?.id) {
    locale = await getUserLocale(session.user.id);
  } else {
    locale = await findMatchingLocale();
  }
  return locale ?? DEFAULT_LOCALE;
};
