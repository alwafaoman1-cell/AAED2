// Unified helper: upload a PDF blob to Storage, then send/share via WhatsApp.
// A manual chat carries a signed link. Direct provider sends retain the PDF attachment.

import { supabase } from "@/integrations/supabase/client";
import { generatePdfFromHtml, DEFAULT_MARGINS } from "@/lib/htmlToPdf";
import { normalizePhone } from "@/lib/phoneUtils";
import { sendUnifiedMessage } from "@/lib/messaging/messagingService";
import { whatsAppText, type WhatsAppIntent } from "@/lib/messaging/whatsappDraft";
import { readWhatsAppMode } from "@/lib/messaging/whatsappMode";

const BUCKET = "invoices-pdf";
const SIGNED_TTL = 60 * 60 * 24 * 30; // 30 days

export interface UploadPdfResult {
  url: string;
  path: string;
  fileName: string;
  size: number;
}

/** Upload an existing Blob to invoices-pdf bucket (tenant-scoped path) and get a signed URL. */
export async function uploadPdfBlob(blob: Blob, fileBaseName: string, subFolder = "shared"): Promise<UploadPdfResult | null> {
  try {
    const { data: tenantId } = await supabase.rpc("get_user_tenant_id");
    if (!tenantId) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeName = fileBaseName.replace(/[^A-Za-z0-9._-]/g, "_");
    const path = `${tenantId}/${subFolder}/${stamp}-${safeName}.pdf`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
      upsert: false, contentType: "application/pdf",
    });
    if (error) { console.warn("upload pdf failed", error); return null; }
    const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(path, SIGNED_TTL);
    return { url: signed?.signedUrl || "", path, fileName: `${safeName}.pdf`, size: blob.size };
  } catch (e) {
    console.warn("uploadPdfBlob exception", e);
    return null;
  }
}

/** Convert HTML string → real PDF Blob (uses html2canvas+jsPDF). */
export async function htmlToPdfBlob(htmlContent: string, fileBaseName: string): Promise<Blob> {
  return generatePdfFromHtml({
    htmlContent,
    fileName: fileBaseName,
    download: false,
    margins: DEFAULT_MARGINS,
  });
}

/** Check if Meta WhatsApp Cloud integration is enabled for the tenant. */
export async function isMetaWhatsAppEnabled(): Promise<boolean> {
  try {
    const { data: tenantId } = await supabase.rpc("get_user_tenant_id");
    if (!tenantId) return false;
    const { data } = await supabase
      .from("tenant_integrations")
      .select("enabled")
      .eq("tenant_id", tenantId)
      .eq("provider", "meta_whatsapp")
      .maybeSingle();
    return !!data?.enabled;
  } catch { return false; }
}

/** Send PDF document via Meta WhatsApp Cloud (link-based — file must be publicly reachable). */
export async function sendPdfViaMetaCloud(args: {
  to: string;            // phone, any format
  pdfUrl: string;        // public/signed URL
  fileName: string;
  caption?: string;
  storagePath?: string;
  fileSize?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const to = normalizePhone(args.to);
  if (!to) return { ok: false, error: "invalid_phone" };
  try {
    const result = await sendUnifiedMessage({
      channel: "whatsapp",
      whatsapp: { expectedMode: "provider" },
      recipientPhone: to,
      body: args.caption || args.fileName,
      messageType: "document",
      templateType: "document_share",
      attachments: [{
        type: "document",
        url: args.pdfUrl,
        fileName: args.fileName,
        caption: args.caption,
        mimeType: "application/pdf",
        fileSize: args.fileSize,
        storagePath: args.storagePath,
      }],
    });
    return ["sent", "delivered", "read"].includes(result.status || "") ? { ok: true }
      : { ok: false, error: whatsAppText("راجع سجل الرسائل لتأكيد الإرسال.", "Check message history for confirmation.") };
  } catch (e: any) {
    return { ok: false, error: e?.message || "network_error" };
  }
}

/** Open wa.me composer with caption + signed URL appended. */
export function openWhatsAppShareLink(args: { phone?: string; caption?: string; pdfUrl: string }, intent: WhatsAppIntent = {}) {
  if (!args.phone || !/^https:\/\//i.test(args.pdfUrl)) throw new Error(whatsAppText("راجع رقم الهاتف ورابط الملف.", "Check the phone and document link."));
  return sendUnifiedMessage({ channel: "whatsapp", recipientPhone: args.phone,
    body: [args.caption?.trim(), args.pdfUrl].filter(Boolean).join("\n"),
    whatsapp: Object.assign(intent, { expectedMode: "manual" as const }) });
}

/** Keep the two paths explicit, even for callers without the preview dialog. */
export async function shareBlobViaWhatsApp(args: {
  blob: Blob;
  fileBaseName: string;
  subFolder?: string;
  phone?: string;
  caption?: string;
  preferMeta?: boolean;
}): Promise<{ ok: boolean; channel: "meta" | "wa.me" | "none"; url?: string; error?: string }> {
  if (!args.phone) return { ok: false, channel: "none", error: "phone_required" };
  const mode = await readWhatsAppMode();
  const uploaded = await uploadPdfBlob(args.blob, args.fileBaseName, args.subFolder || "shared");
  if (!uploaded?.url) return { ok: false, channel: "none", error: "upload_failed" };

  if (mode === "manual") {
    await openWhatsAppShareLink({ phone: args.phone, caption: args.caption, pdfUrl: uploaded.url });
    return { ok: true, channel: "wa.me", url: uploaded.url };
  }
  const r = await sendPdfViaMetaCloud({
    to: args.phone,
    pdfUrl: uploaded.url,
    fileName: uploaded.fileName,
    caption: args.caption,
    storagePath: uploaded.path,
    fileSize: uploaded.size,
  });
  if (r.ok) return { ok: true, channel: "meta", url: uploaded.url };
  return { ok: false, channel: "none", url: uploaded.url, error: r.error };
}
