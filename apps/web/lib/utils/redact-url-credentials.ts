const REDACTED = "[redacted]";

/**
 * Routes whose last path segment is the credential: contact survey links (`/c/<jwt>`), survey invites
 * (`/i/<token>`) and Better Auth's reset callback (`/api/auth/reset-password/<token>`). Matched anywhere,
 * so a base path, a full URL and the SDK's `app:///c/<jwt>` stack frames all count. Our tokens have 22
 * characters or more; the minimum keeps file paths and route patterns such as `/c/[jwt]` readable.
 */
const PATH_TOKEN = /((?:\/|%2F)(?:c|i|reset-password)(?:\/|%2F))[^/?#&\s"'<>[\]]{16,}/gi;

/** `name=value` after `?`, `&` or `#`. Every value goes: a list of secret names would miss the next one. */
const PARAMETER_VALUE = /([?&#][^=?&#\s"'<>]+=)[^&#\s"<>]+/g;

/** The same in a URL that was encoded as a whole, such as `%2Finvite%3Ftoken%3D<jwt>`. */
const ENCODED_PARAMETER_VALUE =
  /((?:%3F|%26|%23)(?:(?!%3F|%26|%23|%3D)[^=?&#\s"'<>])+%3D)(?:(?!%26|%23)[^&#\s"<>])+/gi;

/**
 * Replaces the credentials our links carry in every URL inside `value` with `[redacted]`: the token
 * segment of the routes above, and all query and fragment values. Parameter names and the text around the
 * URL stay, so an error still says which page and which parameters it is about. A quote that closes the
 * URL goes with the value, because `'` is a legal character there.
 */
export const redactUrlCredentials = (value: string): string =>
  value
    .replace(PATH_TOKEN, `$1${REDACTED}`)
    .replace(PARAMETER_VALUE, `$1${REDACTED}`)
    .replace(ENCODED_PARAMETER_VALUE, `$1${REDACTED}`);
