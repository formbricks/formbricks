/**
 * The browser's side of Finish later (ADR 0124): one entry per survey that holds the key of its response in
 * progress, in a session cookie on the customer's own site for "When the browser closes" and in localStorage for
 * every other time. SDK Core owns the values and ends them, since some browsers restore their last session with
 * its cookies.
 */

const PREFIX = "formbricks-in-progress-";

/** Runs `use`; a sandboxed iframe or a private window refuses storage, and a full one a write. */
const attempt = (use: () => void): void => {
  try {
    use();
  } catch {
    // Read as none. A write that failed is noticed by `isKeyStored`.
  }
};

/** Survey ID → value, as every tab of the site sees it now. */
export const readInProgress = (): Record<string, string> => {
  const stored: [string, string][] = [];
  attempt(() => stored.push(...(Object.entries(localStorage) as [string, string][])));
  attempt(() =>
    stored.push(...document.cookie.split("; ").map((cookie) => cookie.split("=") as [string, string]))
  );
  return Object.fromEntries(
    stored
      .filter(([name]) => name.startsWith(PREFIX))
      .map(([name, value]) => [name.slice(PREFIX.length), value])
  );
};

/** `null` removes it. An entry is in one of the two places only, so it leaves the other. */
export const writeInProgress = (surveyId: string, value: string | null, isSession: boolean): void => {
  const name = PREFIX + surveyId;
  attempt(() => {
    if (value === null || isSession) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  });
  const cookie = isSession ? value : null;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  const end = cookie === null ? "; Max-Age=0" : "";
  attempt(() => {
    document.cookie = `${name}=${cookie ?? ""}; Path=/; SameSite=Lax${secure}${end}`;
  });
};

/**
 * On logout. The entry without a survey ID keeps the time, so a save another tab has under way doesn't bring a
 * key back. In a session cookie when localStorage takes no writes: it lasts as long as those tabs.
 */
export const clearInProgress = (): void => {
  for (const surveyId of Object.keys(readInProgress())) writeInProgress(surveyId, null, false);
  const now = String(Date.now());
  writeInProgress("", now, false);
  if (!readInProgress()[""]) writeInProgress("", now, true);
};

/** Whether the browser really stored the key: blocked or full storage fails without telling SDK Core. */
export const isKeyStored = (key: string): boolean =>
  Object.values(readInProgress()).some((value) => value.startsWith(`${key}.`));
