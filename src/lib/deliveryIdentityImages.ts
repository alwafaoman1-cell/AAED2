import { DocumentFileError, validateDocumentFile, type SupportedDocumentMime } from "./documentExtraction/fileSafety";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 25_000_000;
const MAX_EDGE = 1600;
const MAX_URL_LENGTH = 600_000;

class IdentityError extends Error {
  constructor(code: "size" | "type" | "pages" | "invalid") { super(code); }
}

function checkDimensions(width: number, height: number) {
  if (!(width > 0 && height > 0)) throw new IdentityError("invalid");
  if (Math.max(width, height) > 8192 || width * height > MAX_PIXELS) throw new IdentityError("size");
}

// Check encoded dimensions before invoking a decoder. The 8 MiB upload limit
// alone does not bound the decoded size of a highly compressed image.
async function checkImageHeader(file: File, mime: SupportedDocumentMime) {
  const data = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  if (mime === "image/png") return checkDimensions(data.getUint32(16), data.getUint32(20));
  if (mime === "image/webp") {
    const chunk = data.getUint32(12);
    if (chunk === 0x56503820) { // VP8
      return checkDimensions(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    }
    if (chunk === 0x5650384c) { // VP8L
      const packed = data.getUint32(21, true);
      return checkDimensions((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
    }
    if (chunk === 0x56503858) { // VP8X
      if (data.getUint8(20) & 2) throw new IdentityError("type"); // animated
      const dimension = (i: number) => data.getUint16(i, true) + data.getUint8(i + 2) * 65536 + 1;
      return checkDimensions(dimension(24), dimension(27));
    }
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 8 < data.byteLength && data.getUint8(offset) === 0xff) {
      while (data.getUint8(offset) === 0xff) offset++;
      const marker = data.getUint8(offset++);
      if (marker === 0xda || marker === 0xd9) break;
      const length = data.getUint16(offset);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return checkDimensions(data.getUint16(offset + 5), data.getUint16(offset + 3));
      }
      offset += length;
    }
  }
  throw new IdentityError("invalid");
}

async function rasterize(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => Promise<void> | void): Promise<string> {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = Math.ceil(width);
    canvas.height = Math.ceil(height);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new IdentityError("invalid");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await draw(ctx);
    for (const quality of [0.88, 0.76, 0.64]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (!url.startsWith("data:image/jpeg;base64,")) throw new IdentityError("invalid");
      if (url.length <= MAX_URL_LENGTH) return url;
    }
    if (Math.max(width, height) > 1100) {
      const scale = 1100 / Math.max(width, height);
      return await rasterize(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)), small =>
        small.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height));
    }
    throw new IdentityError("size");
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function imagePage(file: File, mime: SupportedDocumentMime) {
  await checkImageHeader(file, mime);
  const draw = (image: CanvasImageSource, width: number, height: number) => {
    checkDimensions(width, height);
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    return rasterize(width * scale, height * scale, ctx =>
      ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height));
  };
  if (typeof createImageBitmap === "function") {
    // Use the browser's default EXIF orientation before discarding all metadata.
    const bitmap = await createImageBitmap(file);
    try { return await draw(bitmap, bitmap.width, bitmap.height); }
    finally { bitmap.close(); }
  }
  const url = URL.createObjectURL(file.slice(0, file.size, mime));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return await draw(image, image.naturalWidth, image.naturalHeight);
  } finally { URL.revokeObjectURL(url); }
}

async function pdfPages(file: File) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, useWorkerFetch: false,
    stopAtErrors: true, maxImageSize: MAX_PIXELS, canvasMaxAreaInBytes: 16 * 1024 * 1024,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > 2) throw new IdentityError("pages");
    const images: string[] = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      try {
        const base = page.getViewport({ scale: 1 });
        checkDimensions(base.width, base.height);
        const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(base.width, base.height) });
        images.push(await rasterize(viewport.width, viewport.height, ctx =>
          page.render({ canvasContext: ctx, viewport, background: "white" }).promise));
      } finally { page.cleanup(); }
    }
    return images;
  } finally { await task.destroy(); }
}

/** Only flattened JPEG pixels leave the device on explicit submission. */
export async function prepareDeliveryIdentity(file: File): Promise<string[]> {
  try {
    const mime = await validateDocumentFile(file, MAX_BYTES);
    return mime === "application/pdf" ? await pdfPages(file) : [await imagePage(file, mime)];
  } catch (error) {
    if (error instanceof IdentityError) throw error;
    if (error instanceof DocumentFileError) throw new IdentityError(error.code === "DOCUMENT_SIZE_INVALID" ? "size" : "type");
    throw new IdentityError("invalid");
  }
}
