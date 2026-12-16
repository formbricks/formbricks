import { TContactAttributes } from "@formbricks/types/contact-attribute";

export const getContactIdentifier = (contactAttributes: TContactAttributes | null): string => {
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty email falls back to the userId
  return contactAttributes?.email || contactAttributes?.userId || "";
};
