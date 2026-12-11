import type { TFunction } from "i18next";
import { V3ApiError } from "@/modules/api/lib/v3-client";

/**
 * The translated line for a translations preview failure (ENG-4009). The internal route answers with
 * fixed, English problem details; the editor must show the user's language, so the client maps the
 * problem's machine-readable code (and the reason the route carries in `invalid_params`) to a translated
 * line. `null` means "nothing specific": the caller shows the generic upload failure.
 */

const invalidReasonMessage = (reason: string | undefined, t: TFunction): string => {
  switch (reason) {
    case "missing_default":
      return t("workspace.surveys.translations.import.errors.no_default_language");
    case "no_language_columns":
      return t("workspace.surveys.translations.import.errors.no_language_columns");
    case "duplicate_locator":
      return t("workspace.surveys.translations.import.errors.duplicate_locator");
    case "duplicate_default":
      return t("workspace.surveys.translations.import.errors.duplicate_default");
    case "duplicate_language":
      return t("workspace.surveys.translations.import.errors.duplicate_language");
    case "missing_locator":
      return t("workspace.surveys.translations.import.errors.missing_locator");
    case "missing_sheet":
      return t("workspace.surveys.translations.import.errors.missing_sheet");
    case "no_data":
      return t("workspace.surveys.translations.import.errors.no_data");
    case "too_large":
      return t("workspace.surveys.translations.import.errors.too_large");
    case "unreadable":
      return t("workspace.surveys.translations.import.errors.unreadable");
    default:
      return t("workspace.surveys.translations.import.errors.invalid_file");
  }
};

export const getTranslationsErrorMessage = (error: unknown, t: TFunction): string | null => {
  if (!(error instanceof V3ApiError)) return null;
  if (error.status === 413) return t("workspace.surveys.translations.import.errors.file_too_large");
  if (error.status === 415) return t("workspace.surveys.translations.import.errors.not_xlsx");

  const paramCode = error.invalid_params?.[0]?.code;
  if (paramCode === "file_unreadable") return t("workspace.surveys.translations.import.errors.unreadable");
  if (paramCode === "document_limit_exceeded") {
    return t("workspace.surveys.translations.import.errors.too_large");
  }

  switch (error.code) {
    // The preview shares the survey import's upload pool: one upload per user, a few per server.
    case "concurrency_limit_reached":
      return t("workspace.surveys.translations.import.errors.upload_running");
    case "capacity_reached":
      return t("workspace.surveys.translations.import.errors.busy");
    case "translations_file_is_survey_export":
      return t("workspace.surveys.translations.import.errors.survey_export");
    case "translations_file_not_recognized":
      return t("workspace.surveys.translations.import.errors.not_translations");
    case "translations_file_from_another_survey":
      return t("workspace.surveys.translations.import.errors.other_survey");
    case "translations_file_invalid": {
      const reason = error.invalid_params?.find(({ name }) => name === "file")?.identifier;
      return invalidReasonMessage(reason, t);
    }
    default:
      return null;
  }
};
