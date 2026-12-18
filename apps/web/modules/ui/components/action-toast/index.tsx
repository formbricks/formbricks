"use client";

import Link from "next/link";
import toast, { type ToastOptions } from "react-hot-toast";
import { Button } from "@/modules/ui/components/button";

/**
 * The one thing a toast can offer to do. `onClick` runs it in place ("Undo", "Try again", "Reload page");
 * `href` goes somewhere: an app path opens in place, a web address in a new tab, a `mailto:` in the mail app.
 */
export type TToastAction = { label: string } & (
  | { onClick: () => void; href?: never }
  | { href: string; onClick?: never }
);

interface ToastMessageProps {
  readonly message: string;
  readonly action?: TToastAction;
  /** The toast this message sits in: acting on it closes it. */
  readonly toastId: string;
}

const ACTION_CLASS = "shrink-0";

const ToastActionButton = ({ action, toastId }: Readonly<{ action: TToastAction; toastId: string }>) => {
  const dismiss = () => toast.dismiss(toastId);
  if (action.href === undefined) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={ACTION_CLASS}
        onClick={() => {
          dismiss();
          action.onClick();
        }}>
        {action.label}
      </Button>
    );
  }
  if (action.href.startsWith("/")) {
    return (
      <Button asChild variant="secondary" size="sm" className={ACTION_CLASS}>
        <Link href={action.href} onClick={dismiss}>
          {action.label}
        </Link>
      </Button>
    );
  }
  // A web address opens in a new tab; a mailto: link opens the mail app in place.
  const newTab = /^https?:\/\//.test(action.href) ? { target: "_blank", rel: "noopener noreferrer" } : {};
  return (
    <Button asChild variant="secondary" size="sm" className={ACTION_CLASS}>
      <a href={action.href} onClick={dismiss} {...newTab}>
        {action.label}
      </a>
    </Button>
  );
};

/**
 * What a toast says, on one line, then at most one action, always drawn as a `secondary` `sm` button, so
 * every toast draws its action the same way. Use it through `actionToast`; render it yourself only where
 * the message has to be translated inside the toast (a helper called outside React, as the
 * storage-not-configured toast is).
 */
export const ToastMessage = ({ message, action, toastId }: ToastMessageProps) => (
  <span className="flex items-center gap-3">
    <span>{message}</span>
    {action ? <ToastActionButton action={action} toastId={toastId} /> : null}
  </span>
);

type TActionToastOptions = ToastOptions & { action?: TToastAction };

const show = (kind: "success" | "error", message: string, { action, ...options }: TActionToastOptions = {}) =>
  toast[kind](
    (instance) => <ToastMessage message={message} action={action} toastId={instance.id} />,
    options
  );

/**
 * A toast with at most one action ("Undo", "Try again", "Reload page"): one line of text, the action as a
 * `secondary` `sm` button beside it, and acting closes the toast. A toast without an action stays a plain
 * `toast.success(message)` / `toast.error(message)`. Never pass JSX to react-hot-toast for an action.
 */
export const actionToast = {
  success: (message: string, options?: TActionToastOptions) => show("success", message, options),
  error: (message: string, options?: TActionToastOptions) => show("error", message, options),
};
