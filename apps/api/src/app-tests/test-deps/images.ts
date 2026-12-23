// Fakes for picture uploads and the image library.
import type { ImageUploads } from "../../modules/image/upload.ts";
import type { LibraryImagesPort, PrivateImagesPort } from "../../modules/image/contracts.ts";
import { unused } from "./unused.ts";

export type ImageOverrides = {
  images?: Partial<ImageUploads>;
  libraryImages?: Partial<LibraryImagesPort>;
  privateImages?: Partial<PrivateImagesPort>;
};

export function imageDeps(overrides: ImageOverrides) {
  const images: ImageUploads = {
    open: false,
    upload: unused("images.upload"),
    reuse: unused("images.reuse"),
    draft: unused("images.draft"),
    ...overrides.images,
  };
  const libraryImages: LibraryImagesPort = {
    read: unused("libraryImages.read"),
    readStored: unused("libraryImages.readStored"),
    readAvatar: unused("libraryImages.readAvatar"),
    ...overrides.libraryImages,
  };
  const privateImages: PrivateImagesPort = {
    read: unused("privateImages.read"),
    ...overrides.privateImages,
  };
  return { images, libraryImages, privateImages };
}
