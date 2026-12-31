import { AwsInstrumentation } from "@opentelemetry/instrumentation-aws-sdk";
import { GrpcInstrumentation } from "@opentelemetry/instrumentation-grpc";
import { HttpInstrumentation, type HttpInstrumentationConfig } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { PinoInstrumentation, type PinoInstrumentationConfig } from "@opentelemetry/instrumentation-pino";
import { RedisInstrumentation } from "@opentelemetry/instrumentation-redis";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import {
  UndiciInstrumentation,
  type UndiciInstrumentationConfig,
} from "@opentelemetry/instrumentation-undici";
import { type NodeSDKConfiguration } from "@opentelemetry/sdk-node";
import { isUntracedFetch } from "./lib/utils/outbound-tracing";

type Instrumentation = Exclude<NonNullable<NodeSDKConfiguration["instrumentations"]>[number], unknown[]>;

export const httpInstrumentationConfig: HttpInstrumentationConfig = {
  ignoreIncomingRequestHook: (req) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    return (
      pathname === "/health" ||
      pathname === "/api/v2/health" ||
      pathname === "/metrics" ||
      pathname.startsWith("/metrics/")
    );
  },
};

export const undiciInstrumentationConfig: UndiciInstrumentationConfig = {
  ignoreRequestHook: isUntracedFetch,
};

export const pinoInstrumentationConfig: PinoInstrumentationConfig = {
  // The dedicated Pino transport is gated by OTEL_LOGS_ENABLED and owns log export.
  disableLogSending: true,
};

/**
 * The instrumentations Formbricks bundles, by the short name `OTEL_NODE_ENABLED_INSTRUMENTATIONS` and
 * `OTEL_NODE_DISABLED_INSTRUMENTATIONS` use (`@opentelemetry/instrumentation-<name>`). They cover the
 * libraries our request paths use; Prisma has its own instrumentation, and pg, fs, dns and net stay off as
 * before. The auto-instrumentations bundle also loaded generic-pool (pool acquires inside @redis/client) and
 * the drivers jackson never loads with Postgres (mysql2, mongodb, tedious); those are dropped (ENG-8653).
 * `alwaysOn` ignores both settings, as `enabled: true` did with @opentelemetry/auto-instrumentations-node.
 */
const BUNDLED_INSTRUMENTATIONS: Record<string, { create: () => Instrumentation; alwaysOn?: boolean }> = {
  http: { create: () => new HttpInstrumentation(httpInstrumentationConfig) },
  undici: { create: () => new UndiciInstrumentation(undiciInstrumentationConfig) },
  ioredis: { create: () => new IORedisInstrumentation() },
  redis: { create: () => new RedisInstrumentation() },
  pino: { create: () => new PinoInstrumentation(pinoInstrumentationConfig) },
  "runtime-node": { create: () => new RuntimeNodeInstrumentation(), alwaysOn: true },
  grpc: { create: () => new GrpcInstrumentation() },
  "aws-sdk": { create: () => new AwsInstrumentation() },
};

export const BUNDLED_INSTRUMENTATION_NAMES = Object.keys(BUNDLED_INSTRUMENTATIONS);

/** A comma-separated instrumentation list; an unset or empty value is no list, as upstream reads it. */
const parseInstrumentationList = (value: string | undefined): string[] | undefined =>
  value
    ? value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : undefined;

/**
 * Picks the bundled instrumentations the environment asks for, with the precedence of
 * @opentelemetry/auto-instrumentations-node: a name in `OTEL_NODE_DISABLED_INSTRUMENTATIONS` is off; when
 * `OTEL_NODE_ENABLED_INSTRUMENTATIONS` is set, only the names it lists are on; otherwise all are. A name in
 * either setting that Formbricks doesn't bundle is reported through `warn` and ignored.
 */
export const selectNodeInstrumentations = (
  env: Record<string, string | undefined>,
  warn: (message: string) => void
): string[] => {
  const enabled = parseInstrumentationList(env.OTEL_NODE_ENABLED_INSTRUMENTATIONS);
  const disabled = parseInstrumentationList(env.OTEL_NODE_DISABLED_INSTRUMENTATIONS) ?? [];
  for (const [setting, names] of [
    ["OTEL_NODE_ENABLED_INSTRUMENTATIONS", enabled ?? []],
    ["OTEL_NODE_DISABLED_INSTRUMENTATIONS", disabled],
  ] as const) {
    // Own keys only: `toString` or `constructor` is not an instrumentation.
    const unbundled = names.filter((name) => !Object.hasOwn(BUNDLED_INSTRUMENTATIONS, name));
    if (unbundled.length > 0) {
      warn(
        `${setting} names ${unbundled.join(", ")}, which Formbricks does not bundle; ignored. ` +
          `Bundled: ${BUNDLED_INSTRUMENTATION_NAMES.join(", ")}.`
      );
    }
  }
  return BUNDLED_INSTRUMENTATION_NAMES.filter(
    (name) =>
      BUNDLED_INSTRUMENTATIONS[name].alwaysOn === true ||
      (!disabled.includes(name) && (enabled === undefined || enabled.includes(name)))
  );
};

/**
 * Creates the instrumentations `selectNodeInstrumentations` picks. One that throws is reported through
 * `onError` and skipped, as the auto-instrumentations bundle did: telemetry must never take the app down.
 */
export const createNodeInstrumentations = (
  names: string[],
  onError: (name: string, error: unknown) => void
): Instrumentation[] =>
  names.flatMap((name) => {
    try {
      return [BUNDLED_INSTRUMENTATIONS[name].create()];
    } catch (error) {
      onError(name, error);
      return [];
    }
  });

const DEFAULT_METRIC_EXPORT_INTERVAL_MS = 60_000;
/** Node's timer limit; a longer interval silently fires after 1 ms and turns every export into a busy loop. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * The OTLP metric export interval, from the standard `OTEL_METRIC_EXPORT_INTERVAL` (milliseconds).
 *
 * The default stays 60 s, but the AuthZed outbox alerts have to land before the 60 s freshness guard
 * trips, which a 60 s export cannot promise for a 15 s warning (ENG-3764) — so an operator alerting on
 * them sets this lower. Anything that is not a positive integer within Node's timer limit falls back to the
 * default rather than failing boot: telemetry must never take the app down.
 */
export const getMetricExportIntervalMs = (value: string | undefined): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TIMER_DELAY_MS
    ? parsed
    : DEFAULT_METRIC_EXPORT_INTERVAL_MS;
};
