// تحويل صور المستخدم إلى WebP قبل الرفع — أصغر حجماً وأخف على السيرفر
// يستخدم Canvas في المتصفح. إذا فشل التحويل أو الملف ليس صورة، يُرجع الملف الأصلي كما هو.

export interface WebpOptions {
  /** الجودة 0..1 — افتراضي 0.85 */
  quality?: number;
  /** أقصى عرض/ارتفاع بالبكسل — افتراضي 2200 */
  maxDimension?: number;
  /** Re-encode existing WebP images too (useful for large camera uploads). */
  reencodeWebp?: boolean;
  /** Allows conversion when the original format cannot be stored. */
  forceWebp?: boolean;
  /** Allows a smaller JPEG when the browser cannot encode WebP. */
  fallbackToJpeg?: boolean;
}

const SKIP_TYPES = new Set(["image/gif", "image/svg+xml", "image/webp"]);

/** يحوّل ملف صورة إلى WebP. غير الصور (PDF...) تُعاد كما هي. */
export async function convertImageToWebp(
  file: File,
  opts: WebpOptions = {},
): Promise<File> {
  try {
    if (!file || !file.type?.startsWith("image/")) return file;
    if (SKIP_TYPES.has(file.type) && !(file.type === "image/webp" && opts.reencodeWebp)) return file;

    const quality = opts.quality ?? 0.85;
    const maxDim = opts.maxDimension ?? 2200;

    // Object URLs avoid a second, base64-expanded copy of a large camera file.
    const objectUrl = URL.createObjectURL(file);
    let img: HTMLImageElement;
    try {
      img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("image load failed"));
        im.src = objectUrl;
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }

    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (!w || !h) return file;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    w = Math.round(w * scale);
    h = Math.round(h * scale);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, w, h);

    const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    let blob = await encode("image/webp");
    if (blob?.type !== "image/webp") {
      if (!opts.fallbackToJpeg) return file;
      // Use the white paper background of the inspection PDF for transparent annotations.
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      blob = await encode("image/jpeg");
      if (!blob || blob.type !== "image/jpeg") return file;
    }
    // Never replace a smaller original with a larger encoded copy.
    if (!opts.forceWebp && blob.size >= file.size) return file;

    const baseName = (file.name || "image").replace(/\.[^.]+$/, "");
    const extension = blob.type === "image/jpeg" ? "jpg" : "webp";
    return new File([blob], `${baseName}.${extension}`, {
      type: blob.type,
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

/** يحوّل ملف صورة إلى WebP ثم يعيده كـ dataURL. للملفات غير الصورية يعيد dataURL الأصلي. */
export async function fileToWebpDataUrl(file: File, opts: WebpOptions = {}): Promise<string> {
  const out = await convertImageToWebp(file, opts);
  return await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(out);
  });
}
