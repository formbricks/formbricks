import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "@formbricks/logger";
import { setProcessRole } from "@/lib/telemetry/process-identity";
import { loggableError } from "@/lib/utils/loggable-error";
import { parseRouteGroups } from "./config";
import { type TUpstreamTarget, createUpstream, startNextChild, waitForUpstream } from "./next-upstream";
import { splitDatabaseUrl } from "./resources";

/**
 * The API server's entry point (ADR 0130): the main process of the container in split mode. It starts
 * Next.js behind it, opens the public port last, and owns shutdown for both.
 *
 * Application modules are imported inside `start`, after the settings below are in place: the database
 * client reads its pool size and telemetry reads the process role when they load.
 */

const NEXT_READY_TIMEOUT_MS = 120_000;
/** After this long a shutdown stops waiting and the process exits non-zero. */
const SHUTDOWN_DEADLINE_MS = 30_000;
const NEXT_STOP_GRACE_MS = 10_000;

const here = dirname(fileURLToPath(import.meta.url));

const readBasePath = (nextDirectory: string | null): string => {
  // The base path is fixed when Next.js is built; its build output is the one place both servers agree on.
  if (nextDirectory === null) return process.env.BASE_PATH ?? "";
  const manifest = JSON.parse(
    readFileSync(join(nextDirectory, ".next/required-server-files.json"), "utf8")
  ) as {
    config: { basePath?: string };
  };
  return manifest.config.basePath ?? "";
};

type TNextProcess = {
  target: TUpstreamTarget;
  exited: Promise<number | null> | null;
  stop: () => Promise<void>;
  basePath: string;
};

const startNext = (databaseUrl: string | undefined): TNextProcess => {
  // `pnpm dev:split` runs `next dev` itself, on a loopback port: it has no way to listen on a socket.
  const devUpstream = process.env.FORMBRICKS_NEXT_DEV_UPSTREAM;
  if (devUpstream && process.env.NODE_ENV === "production") {
    // It sends every page request to another host and leaves Next.js unsupervised.
    throw new Error("FORMBRICKS_NEXT_DEV_UPSTREAM is for development and is refused in production");
  }
  if (devUpstream) {
    const url = new URL(devUpstream);
    return {
      target: { host: url.hostname, port: Number(url.port) },
      exited: null,
      stop: () => Promise.resolve(),
      basePath: readBasePath(null),
    };
  }

  // The bundle is at apps/web/dist/api-server; Next.js is two folders up, in apps/web.
  const nextDirectory = process.env.FORMBRICKS_NEXT_DIRECTORY ?? join(here, "../..");
  // A directory only this user can enter: the socket is how Next.js is reached, and Next.js trusts
  // what arrives on it.
  const socketDirectory = mkdtempSync(join(tmpdir(), "formbricks-next-"));
  const socketPath = join(socketDirectory, "next.sock");
  const child = startNextChild({
    command: process.execPath,
    args: [join(nextDirectory, "online-server.js")],
    env: {
      ...process.env,
      FORMBRICKS_NEXT_SOCKET: socketPath,
      FORMBRICKS_BEHIND_API_SERVER: "1",
      ...(databaseUrl !== undefined && { DATABASE_URL: databaseUrl }),
      // Two exporters cannot share a port: Next.js takes the next one.
      ...(process.env.PROMETHEUS_ENABLED === "1" && {
        PROMETHEUS_EXPORTER_PORT: (Number(process.env.PROMETHEUS_EXPORTER_PORT ?? 9464) + 1).toString(),
      }),
    },
  });
  return {
    target: { socketPath },
    exited: child.exited,
    stop: async () => {
      await child.stop(NEXT_STOP_GRACE_MS);
      rmSync(socketDirectory, { recursive: true, force: true });
    },
    basePath: readBasePath(nextDirectory),
  };
};

type TJobsGlobals = typeof globalThis & {
  formbricksAuthzedOutboxSafetyNet?: { close: () => Promise<void> };
  formbricksJobsRuntimeInitializing?: Promise<unknown>;
  formbricksJobsRuntime?: { close: () => Promise<void> };
  formbricksOnlinePauseDelivery?: { close: () => Promise<void> };
  formbricksServerLifecycle?: { draining: boolean };
};

const stopWorkers = async (): Promise<void> => {
  const globals = globalThis as TJobsGlobals;
  await globals.formbricksAuthzedOutboxSafetyNet?.close();
  await globals.formbricksJobsRuntimeInitializing?.catch(() => undefined);
  await globals.formbricksJobsRuntime?.close();
  await globals.formbricksOnlinePauseDelivery?.close();
};

const start = async (): Promise<void> => {
  setProcessRole("api");
  const groups = parseRouteGroups(process.env.FORMBRICKS_API_ROUTE_GROUPS);
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  const hostname = process.env.HOSTNAME ?? "0.0.0.0";
  const lifecycle = ((globalThis as TJobsGlobals).formbricksServerLifecycle ??= { draining: false });

  let nextDatabaseUrl: string | undefined;
  if (process.env.DATABASE_URL) {
    const { DEFAULT_CONNECTION_LIMIT } = await import("@formbricks/database/prisma-adapter");
    const urls = splitDatabaseUrl(process.env.DATABASE_URL, DEFAULT_CONNECTION_LIMIT);
    process.env.DATABASE_URL = urls.api;
    nextDatabaseUrl = urls.next;
  }

  const next = startNext(nextDatabaseUrl);
  const upstream = createUpstream(next.target);
  let nextReady = false;
  let stopping: Promise<void> | undefined;

  const stop = (exitCode: number): Promise<void> =>
    (stopping ??= (async () => {
      lifecycle.draining = true;
      const deadline = setTimeout(() => {
        logger.error("Shutdown did not finish in time; exiting");
        process.exit(1);
      }, SHUTDOWN_DEADLINE_MS);
      deadline.unref();
      try {
        // Stop accepting and let the requests in flight finish, then the work they left behind.
        await built.app?.drainAndClose();
        await built.app?.afterTasksSettled();
        await stopWorkers();
        upstream.close();
        await next.stop();
      } catch (error) {
        logger.error({ err: loggableError(error) }, "Shutdown failed");
        exitCode = 1;
      }
      process.exit(exitCode);
    })());

  // Assigned once the application is built; a signal can arrive before that.
  const built: { app?: Awaited<ReturnType<typeof import("./app").createApiApp>> } = {};
  // A promise nobody awaited is one request's or one job's failure: report it and keep serving, as the
  // logger's own handler does in a single-process container. After an uncaught exception the state of
  // the process is unknown: finish what is in flight and exit, and the orchestrator starts a clean one.
  process.on("unhandledRejection", (reason) => {
    logger.error({ err: loggableError(reason) }, "Unhandled promise rejection in the API server");
  });
  process.on("uncaughtException", (error) => {
    logger.fatal({ err: loggableError(error) }, "Uncaught exception in the API server; stopping");
    void stop(1);
  });
  process.once("SIGTERM", () => void stop(0));
  process.once("SIGINT", () => void stop(0));
  // Either process ending stops the container: one without the other serves half an application.
  void next.exited?.then((code) => {
    if (stopping) return;
    logger.error({ exitCode: code }, "Next.js exited; stopping the API server");
    void stop(1);
  });

  const { assertAuthRuntimeConfiguration, assertAuthzedRuntimeConfiguration, warnOnAuthSecretRisks } =
    await import("@/lib/env");
  assertAuthzedRuntimeConfiguration();
  assertAuthRuntimeConfiguration();
  warnOnAuthSecretRisks();

  if (process.env.PROMETHEUS_ENABLED === "1" || process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    await import("../instrumentation-node");
  }

  // After telemetry, as in instrumentation.ts, so Sentry does not register a tracer provider first.
  (await import("./sentry")).initSentry();

  const [{ createApiApp }, { mountableRoutes }, frontDoor, domain, errors] = await Promise.all([
    import("./app"),
    import("./route-modules"),
    import("@/lib/front-door/request-headers"),
    import("@/app/middleware/domain-routing"),
    import("./report-error"),
  ]);
  const [workerReadiness, csp, cspHeaders, proxySession, callbackUrl] = await Promise.all([
    import("@/lib/health/worker-readiness"),
    import("@/lib/csp/request-csp"),
    import("@/lib/csp/content-security-policy"),
    import("@/modules/auth/lib/proxy-session"),
    import("@/lib/front-door/callback-url"),
  ]);

  const app = await createApiApp({
    routes: mountableRoutes,
    groups,
    basePath: next.basePath,
    listenHost: hostname,
    listenPort: port,
    upstream,
    isReady: () => nextReady && !lifecycle.draining && !workerReadiness.getWorkerReadinessProblem(),
    stampRequestHeaders: (headers) => {
      frontDoor.stampTrustedRequestHeaders(headers);
      // Proxy sets the nonce and the policy on the request for a page to read. No API handler reads
      // them, and none may ever read a client's copy.
      for (const name of [
        cspHeaders.CSP_NONCE_HEADER,
        cspHeaders.CSP_HEADER,
        cspHeaders.CSP_REPORT_ONLY_HEADER,
      ]) {
        headers.delete(name);
      }
    },
    isAllowedForDomain: (path, headers) => domain.isRequestAllowedForDomain(path, { headers }),
    getPolicyHeaders: (path, cookies) => {
      const policy = csp.getRequestCsp(path, proxySession.getSessionTokenFromRequest({ cookies }) !== null);
      const headers: [string, string][] = [];
      if (policy.policy) headers.push([cspHeaders.CSP_HEADER, policy.policy]);
      if (policy.reportOnlyPolicy) headers.push([cspHeaders.CSP_REPORT_ONLY_HEADER, policy.reportOnlyPolicy]);
      return headers;
    },
    getEarlyResponse: (url, headers, cookies) => {
      const host = headers.get("x-forwarded-host") ?? headers.get("host");
      const protocol = headers.get("x-forwarded-proto")?.includes("https") ? "https" : "http";
      return callbackUrl.getCallbackUrlResponse(
        url,
        host === null ? null : `${protocol}://${host}`,
        async () => (await proxySession.getProxySession({ cookies })) !== null
      );
    },
    onHandlerError: errors.reportHandlerError,
    onAfterTaskError: (error) => {
      logger.error({ err: loggableError(error) }, "A task scheduled after a response failed");
    },
    keepAliveTimeoutMs: process.env.KEEP_ALIVE_TIMEOUT ? Number(process.env.KEEP_ALIVE_TIMEOUT) : undefined,
  });
  built.app = app;
  // Only `next dev` uses a WebSocket (hot reloading). Without this listener Node answers an upgrade
  // request as a plain one, so in production it is routed like any other and nothing is tunnelled.
  if (process.env.FORMBRICKS_NEXT_DEV_UPSTREAM) app.server.on("upgrade", upstream.forwardUpgrade);

  // The job workers, recurring jobs and the setup token run here in split mode (ADR 0133).
  const [{ registerOnlinePauseDelivery }, jobs, setupToken] = await Promise.all([
    import("@/lib/upgrade/pause-delivery"),
    import("../instrumentation-jobs"),
    import("@/lib/instance/setup-token-announcement"),
  ]);
  registerOnlinePauseDelivery();
  void jobs.registerRecurringJobs().catch((error: unknown) => {
    logger.error({ err: loggableError(error) }, "BullMQ recurring job registration failed in the API server");
  });
  void jobs.registerJobsWorker().catch((error: unknown) => {
    logger.error({ err: loggableError(error) }, "BullMQ worker registration failed in the API server");
  });
  setupToken.warnOnE2eTestingInProduction();
  void setupToken.announceSetupTokenOnBoot();

  const abort = new AbortController();
  void next.exited?.then(() => abort.abort());
  await waitForUpstream(next.target, { timeoutMs: NEXT_READY_TIMEOUT_MS, signal: abort.signal });
  nextReady = true;
  if (lifecycle.draining) return;

  // The public port opens last: nothing is accepted before both processes can answer.
  await app.listen({ port, host: hostname });
  logger.info({ port, groups: [...groups] }, "API server listening; Next.js is behind it");
};

start().catch((error: unknown) => {
  logger.fatal({ err: loggableError(error) }, "The API server failed to start");
  process.exit(1);
});
