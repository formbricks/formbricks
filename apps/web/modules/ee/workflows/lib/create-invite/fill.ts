import {
  type TWorkflowCreateInviteActionConfig,
  type TWorkflowInsertBudget,
  type TWorkflowRunContext,
  WORKFLOW_CREATE_INVITE_LIMITS,
  WorkflowTemplateError,
  createWorkflowPayloadBudget,
  findWorkflowRecallTokens,
  getWorkflowInviteLinkParameterName,
  renderWorkflowText,
  renderWorkflowTypedText,
} from "@formbricks/workflows";
import { getVariableDisplayName } from "@/modules/ee/workflows/lib/variable-name";

/**
 * A Create invite step's settings filled in from the run (spec 5.3), before the invites API's create
 * operation checks them. This decides only what is the step's own: how a value fills in, which rows are
 * left off, and the link parameters. Everything the operation checks (fields, the reference's length, an
 * expiry in the past, the contact) is left to it, so the step copies none of its rules.
 */

export type TFilledEmbeddedValue = string | number | boolean;

export interface TFilledCreateInvite {
  /** Rows that fill in empty are left off. */
  embeddedData: Record<string, TFilledEmbeddedValue>;
  contact?: { id: string } | { email: string } | { userId: string };
  externalReference?: string;
  /** An ISO time with an offset. */
  expiresAt?: string;
  /** `key=value&…`, URL-encoded, empty values left off; "" when there are none. */
  linkQuery: string;
}

export type TFillCreateInviteResult =
  | { ok: true; filled: TFilledCreateInvite }
  | { ok: false; error: string };

/** The Variables a text setting inserts, as the editor names them (`@customer.email`), or null for none. */
export const describeTemplateVariables = (template: string): string | null => {
  const paths = [...new Set(findWorkflowRecallTokens(template).map((token) => token.path))];
  return paths.length === 0 ? null : paths.map((path) => `@${getVariableDisplayName(path)}`).join(", ");
};

/** A full time with an offset, the form the invites API takes: `2026-12-31T23:59:00+01:00`. */
const FULL_TIME_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const DAY_MS = 24 * 60 * 60 * 1000;

const NO_INVITE = "No invite was created.";

/** A filled-in value as an invite takes it: text, a number or a boolean; anything else as JSON text. */
const toEmbeddedValue = (value: unknown): TFilledEmbeddedValue | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return JSON.stringify(value);
};

const fillExpiry = (
  expiry: TWorkflowCreateInviteActionConfig["expiry"],
  context: TWorkflowRunContext,
  now: Date,
  budget: TWorkflowInsertBudget
): { expiresAt?: string } | { error: string } => {
  const { type } = expiry;
  switch (type) {
    case "never":
      return {};
    case "afterDays":
      return { expiresAt: new Date(now.getTime() + expiry.days * DAY_MS).toISOString() };
    case "onDate":
      return { expiresAt: expiry.date };
    case "fromVariable": {
      const value = renderWorkflowText(expiry.value, context, budget).trim();
      if (FULL_TIME_WITH_OFFSET.test(value) && !Number.isNaN(Date.parse(value))) return { expiresAt: value };
      const source = describeTemplateVariables(expiry.value) ?? "the step";
      return {
        error: `The expiry from ${source} is not a full date and time with an offset, such as 2026-12-31T23:59:00+01:00. ${NO_INVITE}`,
      };
    }
  }
  throw new Error("Unhandled invite expiry type", { cause: type satisfies never });
};

const fillLinkQuery = (
  parameters: TWorkflowCreateInviteActionConfig["linkParameters"],
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget
): string =>
  parameters
    .map((parameter) => ({
      name: getWorkflowInviteLinkParameterName(parameter),
      value: renderWorkflowText(parameter.value, context, budget),
    }))
    .filter(({ value }) => value !== "")
    .map(({ name, value }) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("&");

const fillWithBudget = (
  config: TWorkflowCreateInviteActionConfig,
  context: TWorkflowRunContext,
  now: Date,
  budget: TWorkflowInsertBudget
): TFillCreateInviteResult => {
  const embeddedData: Record<string, TFilledEmbeddedValue> = {};
  for (const row of config.embeddedData) {
    const value = toEmbeddedValue(renderWorkflowTypedText(row.value, context, budget));
    if (value !== null) embeddedData[row.field] = value;
  }

  let externalReference: string | undefined;
  if (config.externalReference !== "") {
    externalReference = renderWorkflowText(config.externalReference, context, budget);
    if (externalReference === "") {
      // Never "no reference": that would make a new invite on every run for an occasion that has one.
      const source = describeTemplateVariables(config.externalReference);
      return {
        ok: false,
        error: source
          ? `The external reference was empty: ${source} had no value. ${NO_INVITE}`
          : `The external reference was empty. ${NO_INVITE}`,
      };
    }
  }

  const expiry = fillExpiry(config.expiry, context, now, budget);
  if ("error" in expiry) return { ok: false, error: expiry.error };

  const contact = config.contact
    ? ({ [config.contact.by]: renderWorkflowText(config.contact.value, context, budget).trim() } as
        | { id: string }
        | { email: string }
        | { userId: string })
    : undefined;

  return {
    ok: true,
    filled: {
      embeddedData,
      ...(contact ? { contact } : {}),
      ...(externalReference === undefined ? {} : { externalReference }),
      ...expiry,
      linkQuery: fillLinkQuery(config.linkParameters, context, budget),
    },
  };
};

/**
 * Fills a Create invite step's settings from the run. A refusal names the setting or the Variable, never
 * the value. All settings share one budget of filled-in characters
 * (`WORKFLOW_RENDER_LIMITS.maxInsertedPayloadLength`, ENG-7940); past it no invite is made.
 */
export const fillCreateInviteStep = (
  config: TWorkflowCreateInviteActionConfig,
  context: TWorkflowRunContext,
  now: Date
): TFillCreateInviteResult => {
  try {
    return fillWithBudget(config, context, now, createWorkflowPayloadBudget());
  } catch (error) {
    if (error instanceof WorkflowTemplateError) return { ok: false, error: `${error.message}. ${NO_INVITE}` };
    throw error;
  }
};

const UTF8 = new TextEncoder();

/** The invite link with the step's link parameters, or why it is too long (checked before any invite is made). */
export const buildCreateInviteLink = (bareLink: string, linkQuery: string): string =>
  linkQuery === "" ? bareLink : `${bareLink}?${linkQuery}`;

export const isCreateInviteLinkTooLong = (link: string): boolean =>
  UTF8.encode(link).length > WORKFLOW_CREATE_INVITE_LIMITS.maxLinkBytes;
