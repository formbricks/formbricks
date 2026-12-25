// Lint runs before Next generates next-env.d.ts. The app uses Next's static image loader for SVGs too.
/// <reference types="next/image-types/global" />

declare module "@/images/*.svg" {
  const image: import("next/image").StaticImageData;
  export default image;
}
