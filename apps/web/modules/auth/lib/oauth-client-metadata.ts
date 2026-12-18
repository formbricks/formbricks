export type TOAuthPublicClient = {
  client_id?: string;
  client_name?: string;
  client_uri?: string;
  contacts?: string[];
};

export const getHostFromUrl = (value?: string | null): string | null => {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).host;
  } catch {
    return null;
  }
};

/**
 * The host a client_id names when the client identifies itself by a Client ID Metadata Document URL
 * (ENG-2395), so the consent page can show who is asking. A dynamically registered client's id is an
 * opaque string, not a URL, and gives null. Display only: trust comes from the allowlist, never from this.
 */
export const getClientIdHost = (clientId?: string | null): string | null => {
  if (!clientId) {
    return null;
  }

  try {
    const url = new URL(clientId);
    return url.protocol === "https:" ? url.host : null;
  } catch {
    return null;
  }
};

export const isLocalhostHost = (host: string | null): boolean => {
  if (!host) {
    return false;
  }

  if (host.startsWith("[::1]")) {
    return host === "[::1]" || host.startsWith("[::1]:");
  }

  const [hostname] = host.split(":");
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
};
