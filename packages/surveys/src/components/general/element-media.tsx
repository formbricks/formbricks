import { useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { asSafeMediaUrl, convertToEmbedUrl, getVideoUrlWithParams } from "@formbricks/survey-ui/video";
import { ExpandIcon } from "@/components/icons/expand-icon";
import { ImageDownIcon } from "@/components/icons/image-down-icon";
import { cn } from "@/lib/utils";

interface ElementMediaProps {
  imgUrl?: string;
  videoUrl?: string;
  /**
   * Text alternative for the image. Omitted means decorative (`alt=""`): surveys have no alt-text field,
   * and a derived value (e.g. the file name) could leak personal data into the page.
   */
  altText?: string;
  className?: string;
}

export function ElementMedia({ imgUrl, videoUrl, altText, className }: Readonly<ElementMediaProps>) {
  const { t } = useTranslation();
  // Every sink is validated, not just the href. `ZStorageUrl` now rejects unsafe schemes on write, but
  // this component renders survey JSON straight from the API, and rows written before that validation
  // can still carry a `javascript:`/`data:` URL. An unsafe value in `<iframe src>` executes; in
  // `<img src>` it does not, but neither should reach the DOM from stored data.
  const safeVideoUrl = asSafeMediaUrl(videoUrl ? getVideoUrlWithParams(videoUrl) : undefined);
  const safeImgUrl = asSafeMediaUrl(imgUrl);
  const safeHref = asSafeMediaUrl(imgUrl ?? convertToEmbedUrl(videoUrl ?? ""));
  const [isLoading, setIsLoading] = useState(true);

  return (
    // The minimum height only reserves room for the loading skeleton: an unloaded <img> has no size, so the
    // absolutely positioned placeholder would collapse to nothing. Once loaded, the media sets the height —
    // keeping the floor left empty space under any image shorter than 160px (a wide banner, a logo).
    <div className={cn("group/image relative mb-6 block rounded-md", isLoading && "min-h-40", className)}>
      {isLoading ? (
        <div className="absolute inset-auto flex h-full w-full animate-pulse items-center justify-center rounded-md bg-slate-200" />
      ) : null}
      {safeImgUrl ? (
        <img
          key={safeImgUrl}
          src={safeImgUrl}
          alt={altText ?? ""}
          className={cn("rounded-custom mx-auto max-h-[40dvh] object-contain", isLoading ? "opacity-0" : "")}
          onLoad={() => {
            setIsLoading(false);
          }}
          onError={() => {
            setIsLoading(false);
          }}
        />
      ) : null}
      {safeVideoUrl ? (
        <div className="relative">
          <div className="rounded-custom bg-black">
            {/* Only YouTube, Vimeo and Loom embed URLs reach this src (getVideoUrlWithParams). The players
                load blank without scripts and their own origin, so they get both: the pair lets a frame
                lift its sandbox only when it shares the host page's origin, and these never do.
                `allow-presentation` is for casting; the popup tokens keep "Watch on YouTube" and similar
                links opening outside the sandbox. */}
            <iframe
              src={safeVideoUrl}
              // eslint-disable-next-line react/iframe-missing-sandbox -- third-party player origin, see above
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
              title={t("common.question_video")}
              // eslint-disable-next-line typescript/no-deprecated -- removes the iframe border on host pages whose CSS does not
              frameBorder="0"
              className={cn("rounded-custom aspect-video w-full", isLoading ? "opacity-0" : "")}
              onLoad={() => {
                setIsLoading(false);
              }}
              onError={() => {
                setIsLoading(false);
              }}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
        </div>
      ) : null}
      <a
        href={safeHref}
        target="_blank"
        rel="noreferrer"
        aria-label={t("common.open_in_new_tab")}
        className={cn(
          "absolute right-2 bottom-2 flex items-center gap-2 rounded-md bg-slate-800/40 p-1.5",
          "text-white backdrop-blur-lg transition duration-300 ease-in-out",
          "opacity-0 group-hover/image:opacity-100 hover:bg-slate-800/65 focus:opacity-100"
        )}>
        {imgUrl ? <ImageDownIcon size={20} /> : <ExpandIcon size={20} />}
      </a>
    </div>
  );
}
