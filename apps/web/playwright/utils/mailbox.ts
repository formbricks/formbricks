import { expect } from "@playwright/test";

/**
 * Reads the mail the app sends, from the MailHog catcher the E2E stack runs on the SMTP port
 * (`docker-compose.dev.yml` locally, the "Start MailHog" step in e2e.yml in CI).
 *
 * The auth journeys need the links those emails carry, and the tokens behind them cannot be read anywhere
 * else: reset and verification identifiers are stored hashed (`verification.storeIdentifier` in
 * `modules/auth/lib/auth.ts`), and the verification link is a signed JWT that is never stored. Reading
 * the email is also the only way to prove it was sent.
 */
const MAILHOG_API_URL = process.env.MAILHOG_API_URL ?? "http://localhost:8025";

interface MailHogMessage {
  Created: string;
  Content: { Headers: Record<string, string[] | undefined>; Body: string };
}

interface MailHogSearchResult {
  items: MailHogMessage[];
}

/** Undoes quoted-printable soft line breaks and escapes, which nodemailer uses for long HTML lines. */
const decodeQuotedPrintable = (body: string): string =>
  body
    .replaceAll(/=\r?\n/g, "")
    .replaceAll(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)));

const decodeHtmlEntities = (value: string): string =>
  value.replaceAll("&amp;", "&").replaceAll("&#x3D;", "=").replaceAll("&#61;", "=");

const messagesTo = async (address: string): Promise<MailHogMessage[]> => {
  const url = `${MAILHOG_API_URL}/api/v2/search?kind=to&query=${encodeURIComponent(address)}`;
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(
      `No mail catcher at ${MAILHOG_API_URL}. The auth journeys read their links from MailHog: start it ` +
        `(docker compose -f docker-compose.dev.yml up -d mailhog) or set MAILHOG_API_URL. ${String(error)}`
    );
  }
  if (!response.ok) throw new Error(`MailHog search answered HTTP ${response.status}`);
  const { items } = (await response.json()) as MailHogSearchResult;
  // Newest first, so a resent link wins over the one it replaced.
  return items.toSorted((a, b) => Date.parse(b.Created) - Date.parse(a.Created));
};

const linksIn = (message: MailHogMessage): string[] => {
  const body = decodeQuotedPrintable(message.Content.Body);
  return [...body.matchAll(/href="([^"]+)"/g)].map(([, href]) => decodeHtmlEntities(href));
};

/**
 * Waits for an email to `address` carrying a link whose URL matches `link`, and returns that URL. Only mail
 * that arrived after `since` counts, so a test that asks for a second email of the same kind does not get
 * the first one back. Addresses are unique per test, so parallel workers never read each other's mail.
 */
export const waitForEmailLink = async (
  address: string,
  link: RegExp,
  { since = new Date(0), timeout = 30_000 }: { since?: Date; timeout?: number } = {}
): Promise<string> => {
  let found: string | undefined;
  await expect
    .poll(
      async () => {
        const messages = (await messagesTo(address)).filter(
          (message) => Date.parse(message.Created) >= since.getTime()
        );
        found = messages.flatMap(linksIn).find((href) => link.test(href));
        return found;
      },
      { message: `an email to ${address} with a link matching ${String(link)}`, timeout }
    )
    .toBeDefined();
  return found as string;
};

/** The number of emails sent to `address` so far. */
export const countEmailsTo = async (address: string): Promise<number> => (await messagesTo(address)).length;
