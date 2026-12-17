import "server-only";
import Stripe from "stripe";
import { STRIPE_API_VERSION } from "@/lib/constants";
import { env } from "@/lib/env";

/**
 * Per-attempt deadline for one Stripe request. The SDK default is 80 s, so a slow Stripe could hold a
 * billing request, the webhook or the read-through sync for minutes. Stripe normally answers in well
 * under a second; a call that needs longer should pass its own `timeout` in its request options rather
 * than raise this default.
 */
export const STRIPE_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Retries after a timeout, a connection error, a 409 or a 5xx (the SDK default is 2). With one retry a
 * call gives up after about 20.5 s (two attempts plus a 0.5–1 s backoff), inside the 30 s billing-sync
 * lock. Only a `Retry-After` header from Stripe (honoured up to 60 s) stretches that. The SDK adds an
 * idempotency key to every POST once retries are on, so a retried write is replayed, not repeated.
 */
export const STRIPE_MAX_NETWORK_RETRIES = 1;

/** Every Stripe client in billing is built here, so every Stripe call shares the same bounds. */
export const createStripeClient = (secretKey: string): Stripe =>
  new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: STRIPE_REQUEST_TIMEOUT_MS,
    maxNetworkRetries: STRIPE_MAX_NETWORK_RETRIES,
  });

export const stripeClient = env.STRIPE_SECRET_KEY ? createStripeClient(env.STRIPE_SECRET_KEY) : null;
