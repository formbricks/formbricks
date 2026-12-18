import { TEmailTemplateLegalProps } from "@formbricks/email/src/types/email";
import { IMPRINT_ADDRESS, IMPRINT_URL, PRIVACY_URL, TERMS_URL } from "@/lib/constants";

/** The legal links every transactional email's footer carries, from the instance's configuration. */
export const legalProps: TEmailTemplateLegalProps = {
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a blank setting means no link
  privacyUrl: PRIVACY_URL || undefined,
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a blank setting means no link
  termsUrl: TERMS_URL || undefined,
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a blank setting means no link
  imprintUrl: IMPRINT_URL || undefined,
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a blank setting means no address
  imprintAddress: IMPRINT_ADDRESS || undefined,
};
