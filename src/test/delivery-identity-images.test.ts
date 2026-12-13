import { createCanvas, DOMMatrix, loadImage, Path2D } from "@napi-rs/canvas";
import { jsPDF } from "jspdf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareDeliveryIdentity } from "@/lib/deliveryIdentityImages";

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: new URL("../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href,
}));

const close = vi.fn();
const bitmap = vi.fn(async (file: File) => {
  const image = await loadImage(Buffer.from(await file.arrayBuffer()));
  return Object.assign(image, { close });
});

function makePdf(pages: number) {
  const pdf = new jsPDF();
  for (let i = 0; i < pages; i++) {
    if (i) pdf.addPage();
    pdf.setFillColor(i ? 220 : 20, 20, 60);
    pdf.rect(10, 10, 150, 90, "F");
  }
  return new File([pdf.output("arraybuffer")], "synthetic.pdf", { type: "application/pdf" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("DOMMatrix", DOMMatrix);
  vi.stubGlobal("Path2D", Path2D);
  vi.stubGlobal("createImageBitmap", bitmap);
});
afterEach(() => vi.unstubAllGlobals());

describe("delivery identity processing", () => {
  it.each(["image/jpeg", "image/png", "image/webp"] as const)("flattens %s, limits dimensions and releases the bitmap", async mime => {
    const input = createCanvas(2000, 1250);
    input.getContext("2d").fillRect(20, 20, 80, 32);
    const encoded = mime === "image/png" ? input.toBuffer("image/png") : input.toBuffer(mime, 90);
    const file = new File([Uint8Array.from(encoded)], "synthetic." + mime.slice(6), { type: mime });
    const urls = await prepareDeliveryIdentity(file);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    expect(urls[0].length).toBeLessThanOrEqual(600000);
    const output = await loadImage(urls[0]);
    expect([output.width, output.height]).toEqual([1600, 1000]);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([1, 2])("renders every page of a real %i-page PDF in order", async count => {
    const urls = await prepareDeliveryIdentity(makePdf(count));
    expect(urls).toHaveLength(count);
    for (const [i, url] of urls.entries()) {
      expect(url).toMatch(/^data:image\/jpeg;base64,\/9j\//);
      expect(url.length).toBeLessThanOrEqual(600000);
      const sample = createCanvas(1, 1).getContext("2d");
      sample.drawImage(await loadImage(url), -200, -200);
      expect(Math.abs(sample.getImageData(0, 0, 1, 1).data[0] - (i ? 220 : 20))).toBeLessThan(6);
    }
  });

  it("rejects longer PDFs instead of silently dropping pages", async () => {
    await expect(prepareDeliveryIdentity(makePdf(3))).rejects.toThrow("pages");
  });

  it("rejects oversized inputs and decompression hazards before decoding", async () => {
    await expect(prepareDeliveryIdentity(new File([new ArrayBuffer(8 * 1024 * 1024 + 1)], "a.png"))).rejects.toThrow("size");
    const header = Uint8Array.from(createCanvas(1, 1).toBuffer("image/png"));
    const view = new DataView(header.buffer);
    view.setUint32(16, 7000); view.setUint32(20, 6000);
    await expect(prepareDeliveryIdentity(new File([header], "a.png"))).rejects.toThrow("size");
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("rejects disguised or corrupt images without exposing filenames", async () => {
    await expect(prepareDeliveryIdentity(new File(["<svg/>"], "a.jpg", { type: "image/jpeg" }))).rejects.toThrow(/^type$/);
    await expect(prepareDeliveryIdentity(new File([Uint8Array.of(255, 216, 255)], "id.jpg"))).rejects.toThrow(/^invalid$/);
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("fails closed on a failed JPEG export and releases the decoded bitmap", async () => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
    const header = Uint8Array.from(createCanvas(2, 2).toBuffer("image/png"));
    await expect(prepareDeliveryIdentity(new File([header], "id.png"))).rejects.toThrow(/^invalid$/);
    expect(close).toHaveBeenCalledOnce();
  });
});
