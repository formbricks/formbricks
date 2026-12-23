import type { TLocaleMessages } from "./create-i18n";

/**
 * Wraps a locale importer so each locale is imported once: every call for the same locale returns the
 * same promise. `use()` needs a stable one, and switching back to a locale fetches nothing new. A failed
 * load is dropped so the next call retries.
 *
 * The importer keeps its own `import()` with a literal template path, so the bundler still sees which
 * folder it loads from and emits one chunk per locale file.
 */
export const createMemoisedLocaleLoader = (
  importLocale: (locale: string) => Promise<{ default: TLocaleMessages }>
): ((locale: string) => Promise<TLocaleMessages>) => {
  const pending = new Map<string, Promise<TLocaleMessages>>();
  return (locale) => {
    let messages = pending.get(locale);
    if (!messages) {
      messages = importLocale(locale).then((module) => module.default);
      messages.catch(() => pending.delete(locale));
      pending.set(locale, messages);
    }
    return messages;
  };
};
