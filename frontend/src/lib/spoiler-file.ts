import { showsAsImage } from "./safe-mime";

/**
 * A picture sent as a spoiler, marked by its filename: the convention
 * Discord uses. The name is what every signature version already covers, so
 * nobody passing the message on can take the mark off, and an older build
 * still verifies the message and shows the picture. A field of its own would
 * be unsigned there, or signed and refused.
 */
const MARK = "SPOILER_";

export function isSpoilerImage(filename: string | undefined, mimeType: string): boolean {
  return !!filename?.startsWith(MARK) && showsAsImage(mimeType);
}

/** The name to show and save under. Only a picture's mark means anything. */
export function shownFileName(filename: string, mimeType: string): string {
  return isSpoilerImage(filename, mimeType) ? filename.slice(MARK.length) || "image" : filename;
}

/** The same file marked as a spoiler, or with the mark taken off. */
export function withSpoiler(file: File, spoiler: boolean): File {
  if (!showsAsImage(file.type) || isSpoilerImage(file.name, file.type) === spoiler) return file;
  const name = spoiler ? MARK + file.name : shownFileName(file.name, file.type);
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}
