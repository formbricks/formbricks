import { Download, ExternalLink } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";
import { asSafeMediaUrl, convertToEmbedUrl, getVideoUrlWithParams } from "@/lib/video";

interface ElementMediaProps {
  imgUrl?: string;
  videoUrl?: string;
  altText?: string;
}

function ElementMedia({ imgUrl, videoUrl, altText }: Readonly<ElementMediaProps>): React.ReactNode {
  // Every sink is validated, not just the href. `ZStorageUrl` now rejects unsafe schemes on write, but
  // this component renders survey JSON straight from the API, and rows written before that validation
  // can still carry a `javascript:`/`data:` URL. An unsafe value in `<iframe src>` executes; in
  // `<img src>` it does not, but neither should reach the DOM from stored data.
  const safeVideoUrl = asSafeMediaUrl(videoUrl ? getVideoUrlWithParams(videoUrl) : undefined);
  const safeImgUrl = asSafeMediaUrl(imgUrl);
  const safeHref = asSafeMediaUrl(imgUrl ?? convertToEmbedUrl(videoUrl ?? ""));
  const [isLoading, setIsLoading] = React.useState(true);

  if (!safeImgUrl && !safeVideoUrl) {
    return null;
  }

  return (
    // The minimum height only reserves room for the loading skeleton: an unloaded <img> has no size, so the
    // absolutely positioned placeholder would collapse to nothing. Once loaded, the media sets the height —
    // keeping the floor left empty space under any image shorter than 160px (a wide banner, a logo).
    <div className={cn("group/image relative mb-6 block rounded-md", isLoading && "min-h-40")}>
      {isLoading ? (
        <div className="absolute inset-auto flex h-full w-full animate-pulse items-center justify-center rounded-md bg-slate-200" />
      ) : null}
      {safeImgUrl ? (
        <img
          key={safeImgUrl}
          src={safeImgUrl}
          // No text alternative given means decorative (`alt=""`), never a hardcoded "Image".
          alt={altText ?? ""}
          className={cn("mx-auto max-h-[40dvh] rounded-md object-contain", isLoading ? "opacity-0" : "")}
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
          <div className="rounded-md bg-black">
            {/* Only YouTube, Vimeo and Loom embed URLs reach this src (getVideoUrlWithParams). The players
                load blank without scripts and their own origin, so they get both: the pair lets a frame
                lift its sandbox only when it shares the host page's origin, and these never do.
                `allow-presentation` is for casting; the popup tokens keep "Watch on YouTube" and similar
                links opening outside the sandbox. */}
            <iframe
              src={safeVideoUrl}
              // eslint-disable-next-line react/iframe-missing-sandbox -- third-party player origin, see above
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
              title="Question video"
              className={cn("aspect-video w-full rounded-md border-0", isLoading ? "opacity-0" : "")}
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
        aria-label="Open in new tab"
        className="bg-opacity-40 hover:bg-opacity-65 absolute right-2 bottom-2 flex items-center gap-2 rounded-md bg-slate-800 p-1.5 text-white opacity-0 backdrop-blur-lg transition duration-300 ease-in-out group-hover/image:opacity-100">
        {imgUrl ? <Download size={20} /> : <ExternalLink size={20} />}
      </a>
    </div>
  );
}

export { ElementMedia };
export type { ElementMediaProps };
