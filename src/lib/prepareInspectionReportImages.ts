import { fileToWebpDataUrl } from "@/lib/imageToWebp";
import type { InsuranceInspectionData } from "@/lib/insuranceInspectionPdf";

const SMALL_IMAGE_LENGTH = 128 * 1024;
const IMAGE_DATA_URL = /^data:(image\/(?:jpeg|png|webp|heic|heif));base64,/i;

export async function prepareInspectionReportImages(report: InsuranceInspectionData): Promise<InsuranceInspectionData> {
  const optimized = new Map<string, string>();
  const optimize = async (images: string[] | undefined) => {
    if (!Array.isArray(images)) return images;

    const results = [];
    // Decode one full-resolution image at a time to bound memory on phones.
    for (const source of images) {
      const prefix = typeof source === "string" && source.length > SMALL_IMAGE_LENGTH && source.match(IMAGE_DATA_URL)?.[0];
      if (!prefix) {
        results.push(source);
        continue;
      }
      const cached = optimized.get(source);
      if (cached) {
        results.push(cached);
        continue;
      }

      let selected = source;
      try {
        const bytes = Uint8Array.from(atob(source.slice(prefix.length)), (char) => char.charCodeAt(0));
        const file = new File([bytes], "inspection-image", { type: prefix.slice(5, -8).toLowerCase() });
        const resized = await fileToWebpDataUrl(file, { maxDimension: 1600, quality: 0.80, reencodeWebp: true, fallbackToJpeg: true });
        if (resized.length < selected.length) selected = resized;
      } catch {
        // Preserve the source if decoding or encoding fails.
      }
      optimized.set(source, selected);
      results.push(selected);
    }
    return results;
  };

  const photos = await optimize(report.photos);
  const annotatedImages = await optimize(report.annotatedImages);
  if (!optimized.size) return report;
  return { ...report, photos, annotatedImages };
}
