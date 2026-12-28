import type { TUserLocale } from "@formbricks/types/user";

export const APP_LANGUAGE_LABELS: Record<TUserLocale, { "en-US": string; native: string }> = {
  "de-DE": { "en-US": "German", native: "Deutsch" },
  "en-US": { "en-US": "English (US)", native: "English (US)" },
  "es-ES": { "en-US": "Spanish", native: "Español" },
  "fr-FR": { "en-US": "French", native: "Français" },
  "hu-HU": { "en-US": "Hungarian", native: "Magyar" },
  "id-ID": { "en-US": "Indonesian", native: "Bahasa Indonesia" },
  "ja-JP": { "en-US": "Japanese", native: "日本語" },
  "nl-NL": { "en-US": "Dutch", native: "Nederlands" },
  "pt-BR": { "en-US": "Portuguese (Brazil)", native: "Português (Brasil)" },
  "pt-PT": { "en-US": "Portuguese (Portugal)", native: "Português (Portugal)" },
  "ro-RO": { "en-US": "Romanian", native: "Română" },
  "ru-RU": { "en-US": "Russian", native: "Русский" },
  "sv-SE": { "en-US": "Swedish", native: "Svenska" },
  "tr-TR": { "en-US": "Turkish", native: "Türkçe" },
  "zh-Hans-CN": { "en-US": "Chinese (Simplified)", native: "简体中文" },
  "zh-Hant-TW": { "en-US": "Chinese (Traditional)", native: "繁體中文" },
};
