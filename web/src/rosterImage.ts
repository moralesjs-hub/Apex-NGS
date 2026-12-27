import type { FantasyPlayer } from "./fantasy";
import { ReadingError } from "./readingError";
import { readScreen, type ReadRoster } from "./rosterScreen";

/** iOS Safari can't draw a larger canvas. */
const MAX_PIXELS = 12_000_000;
/** A phone's screenshot is about this wide. On a smaller picture the letters are too small to read well. */
const GOOD_WIDTH = 1200;

/** Dark letters on white, large enough to read. Most fantasy apps are light on dark. */
async function prepare(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const wanted = Math.min(3, Math.max(1, GOOD_WIDTH / image.naturalWidth));
    const scale = Math.min(wanted, Math.sqrt(MAX_PIXELS / (image.naturalWidth * image.naturalHeight)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { data } = pixels;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const grey = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      data[i] = grey;
      sum += grey;
    }
    const dark = sum / (data.length / 4) < 128;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = data[i + 1] = data[i + 2] = dark ? 255 - data[i]! : data[i]!;
      data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const NOT_LOADED = "The screenshot reader didn't load. Check your connection and try again.";
/** The files are there by then, so this is only for a browser that can't run the reader. */
const START_WITHIN = 45_000;

/** Fetches a file into the browser's cache. The reader itself never answers when one of its files is missing. */
async function ready(path: string): Promise<string> {
  const { href } = new URL(path, location.href);
  try {
    const response = await fetch(href);
    if (!response.ok) throw new Error(`${href} answered ${response.status}`);
    await response.arrayBuffer();
  } catch (error) {
    console.error(error);
    throw new ReadingError(NOT_LOADED);
  }
  return href;
}

/** `unread` counts the files that aren't pictures this browser can open. */
export type ReadPictures = ReadRoster & { unread: number };

/**
 * Reads the players in screenshots of a team. It all happens in the browser, and the pictures aren't sent anywhere.
 * The reader itself is about 7 MB, so it is only loaded here.
 */
export async function readScreenshots(files: Blob[], players: FantasyPlayer[], onProgress: (share: number) => void): Promise<ReadPictures> {
  const [{ createWorker, OEM, PSM }, worker, core, language] = await Promise.all([
    import("tesseract.js").then((m) => m.default),
    import("tesseract.js/dist/worker.min.js?url"),
    import("tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url"),
    import("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url"),
  ]).catch(() => { throw new ReadingError(NOT_LOADED); });
  const [workerPath, corePath, languagePath] = await Promise.all([worker, core, language].map((file) => ready(file.default))) as [string, string, string];
  let done = 0;
  let fail: (error: Error) => void = () => {};
  const failure = new Promise<never>((_, reject) => { fail = reject; });
  // It can also fail after it has started, when nobody is waiting for this.
  failure.catch(() => {});
  const timer = setTimeout(() => fail(new ReadingError(NOT_LOADED)), START_WITHIN);
  const reader = await Promise.race([failure, createWorker("eng", OEM.LSTM_ONLY, {
    workerPath,
    corePath,
    // The library adds "/eng.traineddata.gz" to this. The question mark keeps that out of the file's own address.
    langPath: `${languagePath}?`,
    workerBlobURL: false,
    cacheMethod: "none",
    logger: ({ status, progress }) => { if (status === "recognizing text") onProgress((done + progress) / files.length); },
    errorHandler: (error: unknown) => { console.error(error); fail(new ReadingError(NOT_LOADED)); },
  })]).finally(() => clearTimeout(timer));
  try {
    await reader.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const texts: string[] = [];
    let unread = 0;
    for (const file of files) {
      const picture = await prepare(file).catch(() => null);
      if (picture) texts.push((await reader.recognize(picture)).data.text);
      else unread += 1;
      done += 1;
    }
    if (texts.length === 0) throw new ReadingError(unread === 1 ? "That file isn't a picture this browser can open." : "Those files aren't pictures this browser can open.");
    return { ...readScreen(texts.join("\n\n"), players), unread };
  } finally {
    await reader.terminate();
  }
}
