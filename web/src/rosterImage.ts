import type { FantasyPlayer } from "./fantasy";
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

/**
 * Reads the players in screenshots of a team. It all happens in the browser, and the pictures aren't sent anywhere.
 * The reader itself is about 7 MB, so it is only loaded here.
 */
export async function readScreenshots(files: Blob[], players: FantasyPlayer[], onProgress: (share: number) => void): Promise<ReadRoster> {
  const [{ createWorker, OEM, PSM }, worker, core, language] = await Promise.all([
    import("tesseract.js").then((m) => m.default),
    import("tesseract.js/dist/worker.min.js?url"),
    import("tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url"),
    import("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url"),
  ]);
  let done = 0;
  const reader = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: new URL(worker.default, location.href).href,
    corePath: new URL(core.default, location.href).href,
    // The library adds "/eng.traineddata.gz" to this. The question mark keeps that out of the file's own address.
    langPath: `${new URL(language.default, location.href).href}?`,
    workerBlobURL: false,
    cacheMethod: "none",
    logger: ({ status, progress }) => { if (status === "recognizing text") onProgress((done + progress) / files.length); },
  });
  try {
    await reader.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const texts: string[] = [];
    for (const file of files) {
      texts.push((await reader.recognize(await prepare(file))).data.text);
      done += 1;
    }
    return readScreen(texts.join("\n\n"), players);
  } finally {
    await reader.terminate();
  }
}
