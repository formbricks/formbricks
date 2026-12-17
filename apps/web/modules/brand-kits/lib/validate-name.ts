import type { TFunction } from "i18next";
import { z } from "zod";
import { BRAND_KIT_NAME_MAX_LENGTH } from "../types";

/** A kit's name, as the create and rename dialogs check it; the endpoint checks it again. */
export const getBrandKitNameFormSchema = (t: TFunction) =>
  z.object({
    name: z
      .string()
      .trim()
      .min(1, t("workspace.settings.brand_kits.name_required"))
      .max(
        BRAND_KIT_NAME_MAX_LENGTH,
        t("workspace.settings.brand_kits.name_too_long", { max: BRAND_KIT_NAME_MAX_LENGTH })
      ),
  });

export type TBrandKitNameForm = z.infer<ReturnType<typeof getBrandKitNameFormSchema>>;
