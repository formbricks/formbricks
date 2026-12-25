export const REDACTED_URL_CREDENTIAL = "[redacted]";

/**
 * Path segments followed by a credential: contact survey links (`/c/<jwt>`), survey invites (`/i/<token>`),
 * survey preview links (`/preview/<token>`) and Better Auth's reset callback (`/api/auth/reset-password/<token>`).
 */
export const CREDENTIAL_PATH_SEGMENTS = ["c", "i", "preview", "reset-password"];

/** The `%` of a character encoded one to four times: each further round turns `%2F` into `%252F`, `%25252F`, … */
const PERCENT = "%(?:25){0,3}";

/**
 * Matched anywhere, so a base path, a full URL and the SDK's `app:///c/<jwt>` stack frames all count. Our
 * tokens have 22 characters or more; the minimum keeps file paths and route patterns such as `/c/[jwt]`
 * readable.
 */
const PATH_TOKEN = new RegExp(
  String.raw`((?:/|${PERCENT}2F)(?:${CREDENTIAL_PATH_SEGMENTS.join("|")})(?:/|${PERCENT}2F))[^/?#&\s"'<>[\]]{16,}`,
  "gi"
);

/**
 * `name=value` after `?`, `&` or `#`. Every value goes: a list of secret names would miss the next one.
 * Only `args[]` stays: production React errors keep their details there (`react.dev/errors/418?args[]=HTML`).
 */
const PARAMETER_VALUE = /([?&#](?!args\[\]=)[^=?&#\s"'<>]+=)[^&#\s"<>]+/g;

/** The same in a URL that was encoded as a whole, up to four times, such as `%2Finvite%3Ftoken%3D<jwt>`. */
const ENCODED_PARAMETER_VALUE = new RegExp(
  String.raw`(${PERCENT}(?:3F|26|23)(?:(?!${PERCENT}(?:3F|26|23|3D))[^=?&#\s"'<>])+${PERCENT}3D)` +
    String.raw`(?:(?!%26|%23)[^&#\s"<>])+`,
  "gi"
);

/**
 * Replaces the credentials our links carry in every URL inside `value` with `[redacted]`: the token
 * segment of the routes above, and the value of every named query and fragment parameter but `args[]`, on
 * any host. Parameter names and the text around the URL stay, so an error still says which page and which
 * parameters it is about. A quote that closes the URL goes with the value, because `'` is a legal character
 * there.
 */
export const redactUrlCredentials = (value: string): string =>
  value
    .replace(PATH_TOKEN, `$1${REDACTED_URL_CREDENTIAL}`)
    .replace(PARAMETER_VALUE, `$1${REDACTED_URL_CREDENTIAL}`)
    .replace(ENCODED_PARAMETER_VALUE, `$1${REDACTED_URL_CREDENTIAL}`);
