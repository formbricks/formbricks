import { Button } from "react-email";
import { TResolvedEmailStyle } from "../types/email-style";

interface EmailButtonProps {
  readonly label: string;
  readonly href: string;
  /** A respondent email's kit colors the button in Brand and Brand text; without it, black and white. */
  readonly emailStyle?: Pick<TResolvedEmailStyle, "brandColor" | "brandTextColor">;
}

export function EmailButton({ label, href, emailStyle }: EmailButtonProps): React.JSX.Element {
  if (emailStyle) {
    return (
      <Button
        className="rounded-md px-6 py-3 text-sm"
        style={{ backgroundColor: emailStyle.brandColor, color: emailStyle.brandTextColor }}
        href={href}>
        {label}
      </Button>
    );
  }

  return (
    <Button className="rounded-md bg-black px-6 py-3 text-sm text-white" href={href}>
      {label}
    </Button>
  );
}

export default EmailButton;
