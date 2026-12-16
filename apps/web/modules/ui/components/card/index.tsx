import * as React from "react";
import { cn } from "@/lib/cn";

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly label?: string;
  readonly description?: string;
  readonly connectText?: string;
  readonly connectHref?: string;
  readonly connectNewTab?: boolean;
  readonly docsText?: string;
  readonly docsHref?: string;
  readonly docsNewTab?: boolean;
  readonly connected?: boolean;
  readonly statusText?: string;
  readonly icon?: React.ReactNode;
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  (
    {
      className,
      label: _label,
      description: _description,
      connectText: _connectText,
      connectHref: _connectHref,
      connectNewTab: _connectNewTab,
      docsText: _docsText,
      docsHref: _docsHref,
      docsNewTab: _docsNewTab,
      connected: _connected,
      statusText: _statusText,
      icon: _icon,
      ...props
    },
    ref
  ) => (
    <div
      ref={ref}
      className={cn("text-card-foreground rounded-xl border border-slate-200 bg-white shadow-xs", className)}
      {...props}
    />
  )
);
Card.displayName = "Card";

const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex flex-col space-y-1.5 p-6", className)} {...props} />
  )
);
CardHeader.displayName = "CardHeader";

interface CardTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  /** The heading level; h3 unless the card is a top-level section of its page. */
  readonly as?: "h2" | "h3";
}

const CardTitle = React.forwardRef<HTMLParagraphElement, CardTitleProps>(
  ({ className, children, as: Heading = "h3", ...props }, ref) => {
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- empty or false children show the hidden label too
    const headingContent = children || <span className="sr-only">Title</span>;

    return (
      <Heading
        ref={ref}
        className={cn("text-2xl leading-none font-semibold tracking-tight", className)}
        {...props}>
        {headingContent}
      </Heading>
    );
  }
);
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<HTMLParagraphElement, React.HTMLAttributes<HTMLParagraphElement>>(
  ({ className, ...props }, ref) => (
    <p ref={ref} className={cn("text-muted-foreground text-sm", className)} {...props} />
  )
);
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn("p-6 pt-0", className)} {...props} />
);
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex items-center p-6 pt-0", className)} {...props} />
  )
);
CardFooter.displayName = "CardFooter";

export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle };
