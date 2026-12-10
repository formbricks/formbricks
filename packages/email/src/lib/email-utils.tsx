import { FileIcon } from "lucide-react";
import { Column, Container, Img, Link, Row, Text } from "react-email";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TFunction } from "../types/translations";
import { cn } from "./cn";

// Simplified version - just get the filename from URL
const getOriginalFileNameFromUrl = (url: string): string => {
  try {
    const urlObj = new URL(url);
    const pathname = urlObj.pathname;
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty last path segment falls back too
    const filename = pathname.split("/").pop() || "file";
    return decodeURIComponent(filename);
  } catch {
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty last path segment falls back too
    return url.split("/").pop() || "file";
  }
};

/**
 * @param textColor A respondent email's Card text. Given, every text of the answer takes it instead of the
 * slate tones and tinted chips, which only read on Formbricks' white card.
 */
export const renderEmailResponseValue = (
  response: string | string[],
  questionType: TSurveyElementTypeEnum,
  t: TFunction,
  overrideFileUploadResponse = false,
  textColor?: string
): React.JSX.Element => {
  const textStyle = textColor ? { color: textColor } : undefined;

  switch (questionType) {
    case TSurveyElementTypeEnum.FileUpload:
      return (
        <Container>
          {overrideFileUploadResponse ? (
            <Text className="mt-0 text-sm break-words whitespace-pre-wrap italic" style={textStyle}>
              {t("emails.render_email_response_value_file_upload_response_link_not_included")}
            </Text>
          ) : (
            Array.isArray(response) &&
            response.map((responseItem) => (
              <Link
                className="mt-2 flex flex-col items-center justify-center rounded-lg bg-slate-200 p-2 text-sm text-black shadow-sm"
                href={responseItem}
                key={responseItem}>
                <FileIcon className="h-4 w-4" />
                <Text className="mx-auto mb-0 truncate text-sm">
                  {getOriginalFileNameFromUrl(responseItem)}
                </Text>
              </Link>
            ))
          )}
        </Container>
      );

    // A Signature answer is a private storage URL (ADR 0023) that needs a login to open, and a relative one
    // an email client cannot resolve, so no email carries it.
    case TSurveyElementTypeEnum.Signature:
      return (
        <Container>
          <Text className="mt-0 text-sm break-words whitespace-pre-wrap italic" style={textStyle}>
            {t("emails.render_email_response_value_signature_link_not_included")}
          </Text>
        </Container>
      );

    case TSurveyElementTypeEnum.PictureSelection:
      return (
        <Container>
          <Row>
            {Array.isArray(response) &&
              response.map((responseItem) => (
                <Column key={responseItem}>
                  <Img alt={responseItem.split("/").pop()} className="m-2 h-28" src={responseItem} />
                </Column>
              ))}
          </Row>
        </Container>
      );

    case TSurveyElementTypeEnum.Ranking:
      // Under a Card text the item loses its slate chip: a light chip with light text on a dark card is unreadable.
      return (
        <Container>
          <Row className={cn("mb-2 text-sm", !textStyle && "text-slate-700")} dir="auto" style={textStyle}>
            {Array.isArray(response) &&
              response.filter(Boolean).map((item, index) => (
                <Row key={item} className="mb-1 flex items-center">
                  <Column className={cn("w-6", !textStyle && "text-slate-400")} style={textStyle}>
                    #{index + 1}
                  </Column>
                  <Column className={cn(!textStyle && "rounded bg-slate-100", "px-2 py-1")} style={textStyle}>
                    {item}
                  </Column>
                </Row>
              ))}
          </Row>
        </Container>
      );

    default:
      return (
        <Text className="mt-0 text-sm break-words whitespace-pre-wrap" dir="auto" style={textStyle}>
          {response as string}
        </Text>
      );
  }
};
