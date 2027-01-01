/** What a cookie write may set besides its name and value. */
export type TRequestCookieOptions = {
  domain?: string;
  expires?: Date | number;
  httpOnly?: boolean;
  maxAge?: number;
  path?: string;
  sameSite?: "lax" | "strict" | "none" | boolean;
  secure?: boolean;
  priority?: "low" | "medium" | "high";
  partitioned?: boolean;
};

export type TRequestCookie = { name: string; value: string };

/**
 * The cookies of the request being answered. A read sees what the request sent plus what this
 * request has written so far; a write is sent with the response.
 */
export type TRequestCookies = {
  get: (name: string) => TRequestCookie | undefined;
  getAll: () => TRequestCookie[];
  has: (name: string) => boolean;
  set: (name: string, value: string, options?: TRequestCookieOptions) => unknown;
  delete: (name: string) => unknown;
};
