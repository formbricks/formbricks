import type { TFunction } from "i18next";

export const getResponseDialogText = ({
  currentIndex,
  matchCount,
  hasUnlistedResponse = false,
  t,
}: {
  currentIndex: number;
  matchCount: number | null;
  hasUnlistedResponse?: boolean;
  t: TFunction;
}) => {
  const title = t("workspace.surveys.responses.response_details");
  // A link can prepend a response outside the loaded rows. Its filtered position is unknown.
  const current = hasUnlistedResponse ? currentIndex : currentIndex + 1;
  if (current === 0) return { title, description: t("common.response") };

  const description =
    matchCount === null || matchCount < current
      ? t("workspace.surveys.responses.response_number", { current })
      : t("workspace.surveys.responses.response_position", { current, total: matchCount });
  return { title, description };
};
