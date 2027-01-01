import { PrismaPg } from "@prisma/adapter-pg";
import { cpus } from "node:os";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import { logger } from "@formbricks/logger";
import { getPgConnectionConfig } from "./pg-connection-config";

interface TParsedPrismaPgConfig {
  adapter: PrismaPg;
  connectionString: string;
  /**
   * How long a request queues for a pooled connection before pg-pool rejects it; 0 means unbounded.
   * Exposed so the Prisma client's `maxWait` can be derived from it (see `client-options.ts`).
   */
  poolAcquireTimeoutMillis: number;
}

/** pg-pool's acquire timeout when `DATABASE_URL` carries neither `pool_timeout` nor `connect_timeout`. */
export const DEFAULT_POOL_ACQUIRE_TIMEOUT_MS = 5_000;

const IDLE_IN_TRANSACTION_SESSION_TIMEOUT_PARAM = "idle_in_transaction_session_timeout";
// Postgres stores the setting as a 32-bit int of milliseconds and refuses the connection otherwise.
const MAX_POSTGRES_TIMEOUT_MS = 2_147_483_647;
/** The longest delay Node's setTimeout honours; pg-pool and Prisma arm their wait timers with one. */
export const MAX_TIMER_MS = 2_147_483_647;

const PRISMA_ONLY_PARAMS = new Set([
  "connection_limit",
  "pool_timeout",
  "connect_timeout",
  "max_idle_connection_lifetime",
  "max_connection_lifetime",
  "pgbouncer",
  "schema",
  "socket_timeout",
  "statement_cache_size",
]);

// Strictly positive — for params where 0 makes no sense (e.g. connection pool size).
const toPositiveInt = (value: string | null): number | undefined => {
  if (value === null || value.trim() === "") {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

// Non-negative — for params where 0 has the documented meaning of "disable /
// unlimited" (e.g. connect_timeout=0 means wait indefinitely, idle lifetime=0
// means never expire). Preserves Prisma 6 semantics for these knobs.
const toNonNegativeInt = (value: string | null): number | undefined => {
  if (value === null || value.trim() === "") {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const toMillis = (seconds: number | undefined): number | undefined =>
  seconds === undefined ? undefined : seconds * 1000;

// Match Prisma 6's default connection_limit: 2 * num_logical_cpus + 1, min 2.
// pg's own default is a hardcoded 10, which silently halves pool capacity on
// 8+ core hosts. Compute once at module load; cpu count is fixed for the
// process lifetime.
export const DEFAULT_CONNECTION_LIMIT = Math.max(2 * cpus().length + 1, 2);
const POSTGRES_POOL_CONNECTION_FAILED_EVENT = "postgres_pool_connection_failed";

type TConnectionFailurePhase = "acquired_connection" | "connection_establishment" | "idle_connection";

type TPoolConnectCallback = (
  error: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: unknown) => void
) => void;

const getSafeErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;

  const code = error.code;
  if (typeof code !== "string" || !/^(?:[0-9A-Z]{5}|E[A-Z0-9_]{2,31})$/.test(code)) return undefined;

  return code;
};

const classifyConnectionFailure = (error: unknown): string => {
  const errorCode = getSafeErrorCode(error);
  if (errorCode === "ETIMEDOUT") return "connection_timeout";
  if (errorCode === "ECONNRESET") return "connection_reset";
  if (errorCode === "ECONNREFUSED") return "connection_refused";
  if (errorCode === "EHOSTUNREACH" || errorCode === "ENETUNREACH") return "network_unreachable";

  if (error instanceof Error && error.message === "Connection terminated due to connection timeout") {
    return "connection_timeout";
  }

  return "database_connection_error";
};

const logConnectionFailure = (
  pool: Pool,
  connectionTimeoutMillis: number,
  phase: TConnectionFailurePhase,
  error: unknown
): void => {
  const errorCode = getSafeErrorCode(error);

  logger.error(
    {
      event: POSTGRES_POOL_CONNECTION_FAILED_EVENT,
      phase,
      classification: classifyConnectionFailure(error),
      ...(errorCode !== undefined && { error_code: errorCode }),
      connection_timeout_ms: connectionTimeoutMillis,
      pool_total_connections: pool.totalCount,
      pool_idle_connections: pool.idleCount,
      pool_waiting_requests: pool.waitingCount,
    },
    "PostgreSQL pool connection failed"
  );
};

/** How many connections the process's PostgreSQL pools hold, and how many requests wait for one. */
export interface TPostgresPoolStats {
  /** Connections open, in use or idle. */
  total: number;
  /** Open connections no query is using. */
  idle: number;
  /** Requests queued for a connection because every one is in use and the pool is at its limit. */
  waiting: number;
  /** The most connections the pools may open. */
  max: number;
}

// One registry per process, whichever build of this package (ESM or CJS) created the pool.
const POOL_REGISTRY_KEY = Symbol.for("formbricks.database.postgres-pools");
const getPoolRegistry = (): Set<Pool> => {
  const holder = globalThis as { [POOL_REGISTRY_KEY]?: Set<Pool> };
  holder[POOL_REGISTRY_KEY] ??= new Set<Pool>();
  return holder[POOL_REGISTRY_KEY];
};

/**
 * The state of every PostgreSQL pool this process has open, added up. Reads counters pg-pool already
 * keeps, so it is safe to call on every metrics collection.
 */
export const getPostgresPoolStats = (): TPostgresPoolStats => {
  const stats: TPostgresPoolStats = { total: 0, idle: 0, waiting: 0, max: 0 };
  for (const pool of getPoolRegistry()) {
    stats.total += pool.totalCount;
    stats.idle += pool.idleCount;
    stats.waiting += pool.waitingCount;
    stats.max += pool.options.max;
  }
  return stats;
};

class InstrumentedPool extends Pool {
  constructor(
    config: PoolConfig,
    private readonly connectionTimeoutMillis: number
  ) {
    super(config);
    getPoolRegistry().add(this);
  }

  override end(): Promise<void>;
  override end(callback: () => void): void;
  override end(callback?: () => void): Promise<void> | void {
    getPoolRegistry().delete(this);
    return callback ? super.end(callback) : super.end();
  }

  connect(): Promise<PoolClient>;
  connect(callback: TPoolConnectCallback): void;
  connect(callback?: TPoolConnectCallback): Promise<PoolClient> | void {
    if (callback) {
      return super.connect((error, client, done) => {
        if (error) {
          logConnectionFailure(this, this.connectionTimeoutMillis, "connection_establishment", error);
        }
        callback(error, client, done);
      });
    }

    return super.connect().catch((error: unknown) => {
      logConnectionFailure(this, this.connectionTimeoutMillis, "connection_establishment", error);
      throw error;
    });
  }
}

const getConnectionString = (url: URL): string => {
  const sanitizedUrl = new URL(url.toString());

  PRISMA_ONLY_PARAMS.forEach((param) => {
    sanitizedUrl.searchParams.delete(param);
  });
  // Resolved by `resolveIdleInTransactionSessionTimeout` and passed as a pool option. Left in the URL,
  // pg would apply it on top of that option — the connection string wins in pg — and read "60s" as
  // 60 ms.
  sanitizedUrl.searchParams.delete(IDLE_IN_TRANSACTION_SESSION_TIMEOUT_PARAM);

  return sanitizedUrl.toString();
};

// The effective `idle_in_transaction_session_timeout`, in milliseconds; undefined means "send nothing",
// leaving the server's own setting in place.
//   URL param absent     → undefined: the backstop is opt-in, so every existing install is unaffected
//   URL param = 0        → undefined: the way to say "send nothing" in as many words
//   URL param = n        → n
//   URL param blank or invalid → warn and send nothing, rather than guess a value nobody asked for
const resolveIdleInTransactionSessionTimeout = (url: URL): number | undefined => {
  // `null` is "the operator did not ask for it". A value that is present but blank is a mistake worth
  // naming, so it falls through to the warning below instead of passing for an absent parameter.
  const parameter = url.searchParams.get(IDLE_IN_TRANSACTION_SESSION_TIMEOUT_PARAM);
  if (parameter === null) return undefined;

  const raw = parameter.trim();

  // Digits only: parseInt would read "60s" as 60 and pass an off-by-1000 value straight through.
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value > MAX_POSTGRES_TIMEOUT_MS) {
    // Only the parameter's own value is logged — never the URL, which carries credentials.
    logger.warn(
      { [IDLE_IN_TRANSACTION_SESSION_TIMEOUT_PARAM]: raw },
      "Invalid idle_in_transaction_session_timeout in DATABASE_URL (expected integer milliseconds, 0 to disable); not sending it."
    );
    return undefined;
  }

  // `pgbouncer=true` (Prisma's convention) says a pooler sits in front, and PgBouncer refuses a
  // connection carrying a startup parameter it does not know — this one included, unless it is listed in
  // `ignore_startup_parameters`. An explicit value is still sent, because the operator asked for it, but
  // say out loud what that means for the connection.
  if (value && url.searchParams.get("pgbouncer")?.trim().toLowerCase() === "true") {
    logger.warn(
      { [IDLE_IN_TRANSACTION_SESSION_TIMEOUT_PARAM]: value, reason: "pgbouncer=true" },
      "DATABASE_URL declares PgBouncer and sets idle_in_transaction_session_timeout; sending it, which PgBouncer refuses unless the parameter is listed in ignore_startup_parameters."
    );
  }

  return value || undefined;
};

// `pool_timeout` in whole seconds; undefined when absent or unusable, so connect_timeout decides.
const resolvePoolTimeoutSeconds = (url: URL): number | undefined => {
  const raw = url.searchParams.get("pool_timeout")?.trim();
  if (raw === undefined || raw === "") return undefined;

  // Digits only: parseInt would read "10s" as 10 and "-1" would slip past as a negative timer.
  const seconds = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  // Node clamps a timer above 2^31-1 ms to 1 ms, which would fail every queued request at once.
  if (!Number.isSafeInteger(seconds) || seconds * 1000 > MAX_TIMER_MS) {
    // Only the parameter's own value is logged — never the URL, which carries credentials.
    logger.warn(
      { pool_timeout: raw },
      "Invalid pool_timeout in DATABASE_URL (expected integer seconds up to 2147483, 0 to wait indefinitely); ignoring it."
    );
    return undefined;
  }

  return seconds;
};

export const createPrismaPgAdapter = (databaseUrl = process.env.DATABASE_URL): TParsedPrismaPgConfig => {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to create a Prisma PostgreSQL adapter.");
  }

  if (databaseUrl.startsWith("prisma://") || databaseUrl.startsWith("prisma+postgres://")) {
    throw new Error(
      "Prisma Accelerate URLs are not supported by Formbricks' PostgreSQL adapter. Use a direct PostgreSQL DATABASE_URL."
    );
  }

  const { connectionString: tlsConnectionString, ssl } = getPgConnectionConfig(databaseUrl);
  const parsedUrl = new URL(tlsConnectionString);
  const schema = parsedUrl.searchParams.get("schema") ?? undefined;
  // connection_limit must be strictly positive; max:0 in pg disables the pool.
  // Fall back to Prisma 6's formula so multi-core hosts keep their previous
  // capacity instead of silently dropping to pg's default of 10.
  const connectionLimit =
    toPositiveInt(parsedUrl.searchParams.get("connection_limit")) ?? DEFAULT_CONNECTION_LIMIT;
  // pg-pool has one timer, connectionTimeoutMillis, and it bounds both how long a request queues for a
  // free connection when the pool is full ("timeout exceeded when trying to connect") and how long a new
  // connection may take to establish. pool_timeout is Prisma's "max wait for a pooled connection", the
  // queue half, so it sets the timer when present; otherwise connect_timeout does, as it always has.
  // For both, 0 means "wait indefinitely" (Prisma 6 semantics; pg-pool arms no timer for 0).
  const connectTimeoutSeconds = toNonNegativeInt(parsedUrl.searchParams.get("connect_timeout"));
  const poolTimeoutSeconds = resolvePoolTimeoutSeconds(parsedUrl);
  const connectionTimeoutMillis =
    toMillis(poolTimeoutSeconds ?? connectTimeoutSeconds) ?? DEFAULT_POOL_ACQUIRE_TIMEOUT_MS;
  // 0 = "never expire idle connections" (Prisma 6 semantics).
  const maxIdleConnectionLifetime = toMillis(
    toNonNegativeInt(parsedUrl.searchParams.get("max_idle_connection_lifetime"))
  );
  // 0 = "no max lifetime" (Prisma 6 semantics).
  const maxConnectionLifetime = toNonNegativeInt(parsedUrl.searchParams.get("max_connection_lifetime"));
  const idleInTransactionSessionTimeout = resolveIdleInTransactionSessionTimeout(parsedUrl);
  const connectionString = getConnectionString(parsedUrl);

  const poolConfig: PoolConfig = {
    connectionString,
    connectionTimeoutMillis,
    idleTimeoutMillis: maxIdleConnectionLifetime ?? 300_000,
    max: connectionLimit,
    ...(maxConnectionLifetime !== undefined && { maxLifetimeSeconds: maxConnectionLifetime }),
    ...(ssl !== undefined && { ssl }),
    ...(idleInTransactionSessionTimeout !== undefined && {
      idle_in_transaction_session_timeout: idleInTransactionSessionTimeout,
    }),
  };
  const pool = new InstrumentedPool(poolConfig, connectionTimeoutMillis);

  return {
    adapter: new PrismaPg(pool, {
      ...(schema !== undefined && { schema }),
      disposeExternalPool: true,
      onPoolError: (error) => {
        logConnectionFailure(pool, connectionTimeoutMillis, "idle_connection", error);
      },
      onConnectionError: (error) => {
        logConnectionFailure(pool, connectionTimeoutMillis, "acquired_connection", error);
      },
    }),
    connectionString,
    // pg-pool arms its queue timer from `connectionTimeoutMillis` (0 disables it).
    poolAcquireTimeoutMillis: connectionTimeoutMillis,
  };
};
