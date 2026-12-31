import { NextResponse } from "next/server";
import { logger } from "@formbricks/logger";
import { RequestBodyTooLargeError, readRequestBodyWithLimit } from "@/app/lib/api/request-body";
import { getRequestHeaders, withRequestScope } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { webhookHandler } from "@/modules/ee/billing/api/lib/stripe-webhook";

const handlePost = async (request: Request) => {
  try {
    const body = await readRequestBodyWithLimit(request);
    const requestHeaders = await getRequestHeaders();
    const signature = requestHeaders.get("stripe-signature");

    if (!signature) {
      logger.warn("Stripe signature missing from request headers.");
      return NextResponse.json({ message: "Stripe signature missing" }, { status: 400 });
    }

    const result = await webhookHandler(body, signature);

    if (result.status !== 200) {
      // A failed handler answers a string message; only a success carries the `{ received }` object.
      const errorMessage =
        (typeof result.message === "string" && result.message) || "Webhook processing error";
      logger.error({ status: result.status }, "Stripe webhook handler failed");
      return NextResponse.json({ message: errorMessage }, { status: result.status });
    }

    return NextResponse.json(result.message || { received: true }, { status: 200 });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ message: "Payload Too Large" }, { status: 413 });
    }

    logger.error(loggableError(error), "Unhandled error in Stripe webhook POST handler");
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
};

export const POST = withRequestScope(handlePost);
