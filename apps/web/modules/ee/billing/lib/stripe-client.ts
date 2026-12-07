import "server-only";
import Stripe from "stripe";
import { STRIPE_API_VERSION } from "@/lib/constants";
import { env } from "@/lib/env";

/**
 * Per-attempt deadline for one Stripe request. The SDK default is 80 s, so a slow Stripe could hold a
 * billing request, the webhook or the read-through sync for minutes. Stripe answers in well under a
 * second normally; 15 s still leaves room for a slow subscription write.
 */
export const STRIPE_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Retries after a timeout, connection error, 409 or 5xx (the SDK default is 2). One retry keeps the
 * worst case near 30 s. The SDK adds an idempotency key to every POST once retries are on, so a retried
 * write is replayed rather than repeated.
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
