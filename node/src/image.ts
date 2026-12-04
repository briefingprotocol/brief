import { imageSize } from "image-size";
import { IMAGE_TYPE_BY_NAME, type ImageType } from "./plaintext.ts";

// What the bytes are, from the file itself whatever its name says, with width and height as
// displayed (EXIF orientation applied). null when it is not one of the four types.
export function inspectImage(bytes: Uint8Array): { type: ImageType; width: number; height: number } | null {
  let size: ReturnType<typeof imageSize>;
  try {
    size = imageSize(bytes);
  } catch {
    return null;
  }
  // Only the map's own names: not one an object inherits, such as `constructor`.
  const name = size.type as keyof typeof IMAGE_TYPE_BY_NAME | undefined;
  const type = name && Object.hasOwn(IMAGE_TYPE_BY_NAME, name) ? IMAGE_TYPE_BY_NAME[name] : undefined;
  if (!type || !size.width || !size.height) return null;
  // EXIF orientations 5-8 rotate by 90°, so the image is displayed with width and height swapped.
  // Any other value, 9 and up included, is no rotation the spec knows.
  const orientation = size.orientation ?? 1;
  const rotated = orientation >= 5 && orientation <= 8;
  return {
    type,
    width: rotated ? size.height : size.width,
    height: rotated ? size.width : size.height,
  };
}
