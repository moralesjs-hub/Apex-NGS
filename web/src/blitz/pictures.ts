import type { Picture } from "./chat";

export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_FILE = 15 * 1024 * 1024;
/** Four pictures and the text of a chat have to stay under the API's 4 MB. */
export const MAX_URL = 900_000;
/** Longest side in pixels, then the quality. Each is tried until the picture is small enough. */
const TRIES: [number, number][] = [[1400, 0.85], [1400, 0.7], [1024, 0.7], [1024, 0.5]];

/** With a sentence for the visitor. */
export class PictureError extends Error {}

export const picturesIn = (files: FileList | File[]) => [...files].filter((file) => file.type.startsWith("image/"));

const asUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new PictureError("This picture can't be read. Try another one."));
    reader.readAsDataURL(file);
  });

/** Makes a picture small enough to send. Small PNGs stay as they are, so the text in a screenshot stays sharp. */
export async function shrink(file: File): Promise<Picture> {
  if (!PICTURE_TYPES.includes(file.type)) throw new PictureError("Blitz can read PNG, JPEG and WebP pictures. Take a screenshot of this one and add that.");
  if (file.size > MAX_FILE) throw new PictureError("This picture is over 15 MB. Crop it or take a screenshot of the part you mean.");
  const name = (file.name || "Screenshot").slice(0, 120);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PictureError("This picture can't be opened. Try another one.");
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    if (file.type === "image/png" && longest <= TRIES[0]![0]) {
      const url = await asUrl(file);
      if (url.length <= MAX_URL) return { name, type: file.type, url };
    }
    for (const [side, quality] of TRIES) {
      const scale = Math.min(1, side / longest);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) break;
      // JPEG has no transparency, and would show it as black.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.startsWith("data:image/jpeg") && url.length <= MAX_URL) return { name, type: "image/jpeg", url };
    }
  } finally {
    bitmap.close();
  }
  throw new PictureError("This picture is too big to send. Crop it to the part you mean.");
}
