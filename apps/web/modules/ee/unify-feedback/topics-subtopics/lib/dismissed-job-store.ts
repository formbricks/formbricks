/**
 * The job card a reader dismissed, per dataset and per browser, so an ended job's card stays hidden until
 * the next job. Losing it costs nothing: the card shows again.
 */
const storageKey = (datasetId: string) => `formbricks-topics-dismissed-job:${datasetId}`;

/** Sent on this page when a card is dismissed here; other tabs get `storage`. */
const CHANGE_EVENT = "formbricks-topics-dismissed-job-change";

/** The dismissed job's ID, or `null`; on the server and when storage is refused, none. */
export const readDismissedTopicJob = (datasetId: string): string | null => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(storageKey(datasetId));
  } catch {
    // Storage refused (Safari's private mode throws): nothing dismissed.
    return null;
  }
};

export const dismissTopicJob = (datasetId: string, jobId: string): void => {
  try {
    window.localStorage.setItem(storageKey(datasetId), jobId);
  } catch {
    // Storage refused or full: the card stays, as nothing can remember it.
    return;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
};

export const subscribeToDismissedTopicJob = (onChange: () => void): (() => void) => {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
};
