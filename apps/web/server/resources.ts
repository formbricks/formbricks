/**
 * In split mode the container's memory and database connections are shared by two processes (ADR
 * 0130). An operator sizes the container, not each process, so the settings that exist today stay a
 * container total and are divided here at start-up. The halves are a starting point: the load test
 * (ENG-8717) sets the real ratio.
 */

const CONNECTION_LIMIT_PARAM = "connection_limit";

/**
 * Two database URLs whose pools add up to the one the URL asks for (or to `defaultLimit` when it asks
 * for none). Each process gets at least one connection, so a total of 1 becomes 2.
 */
export const splitDatabaseUrl = (
  databaseUrl: string,
  defaultLimit: number
): { api: string; next: string } => {
  const withLimit = (limit: number): string => {
    const url = new URL(databaseUrl);
    url.searchParams.set(CONNECTION_LIMIT_PARAM, limit.toString());
    return url.toString();
  };
  const requested = Number.parseInt(new URL(databaseUrl).searchParams.get(CONNECTION_LIMIT_PARAM) ?? "", 10);
  const total = Number.isInteger(requested) && requested > 0 ? requested : defaultLimit;
  // The API server also runs the job workers, so the odd connection goes to it.
  return {
    api: withLimit(Math.max(1, Math.ceil(total / 2))),
    next: withLimit(Math.max(1, Math.floor(total / 2))),
  };
};

const HEAP_OPTION = /--max[-_]old[-_]space[-_]size=(\d+)/;

/**
 * `NODE_OPTIONS` for one of the two processes: an explicit heap limit is halved, and anything else is
 * passed on as it is. Without an explicit limit Node sizes each heap from the container's memory.
 */
export const halveHeapOption = (nodeOptions: string | undefined): string | undefined =>
  nodeOptions?.replace(
    HEAP_OPTION,
    (_match, megabytes: string) => `--max-old-space-size=${Math.max(64, Math.floor(Number(megabytes) / 2))}`
  );
