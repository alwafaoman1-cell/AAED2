import { supabase } from "@/integrations/supabase/client";
import { normalizePhone } from "@/lib/phoneUtils";
import { readSystemPreferences } from "@/lib/systemPreferences";
import { getFunctionErrorMessage } from "@/lib/functionErrors";
import { readWhatsAppDispatchScope } from "./whatsappMode";
import { handOffWhatsAppDraft, whatsAppText, type WhatsAppIntent } from "./whatsappDraft";

export type MessageChannel = "whatsapp" | "email" | "phone";
export type MessageDirection = "outbound" | "inbound";
export type MessageAttachmentType = "document" | "image" | "audio" | "pdf" | "link";

export interface UnifiedMessageAttachment {
  type: MessageAttachmentType;
  url?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  storagePath?: string;
  caption?: string;
}

export interface SendUnifiedMessageArgs {
  channel: MessageChannel;
  body?: string;
  subject?: string;
  recipientPhone?: string;
  recipientEmail?: string;
  templateType?: string;
  templateName?: string;
  templateLanguage?: string;
  templateComponents?: unknown[];
  messageType?: "text" | "template" | "document" | "image";
  idempotencyKey?: string;
  customerId?: string | null;
  vehicleId?: string | null;
  workOrderId?: string | null;
  claimId?: string | null;
  invoiceId?: string | null;
  shortLink?: string | null;
  attachments?: UnifiedMessageAttachment[];
  callResult?: string;
  callNotes?: string;
  followUpAt?: string | null;
  dryRun?: boolean;
  /** UI context only. Never serialize window handles or callbacks. */
  whatsapp?: WhatsAppIntent;
}

export interface SendUnifiedMessageResult {
  ok: boolean;
  status?: string;
  error?: string | null;
  logId?: string;
  providerMessageId?: string | null;
  waUrl?: string;
}

async function normalizeRecipientPhone(phone?: string | null): Promise<string> {
  const prefs = await readSystemPreferences();
  return normalizePhone(phone, prefs.defaultCountryCode);
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(36);
}

export function buildMessageIdempotencyKey(args: {
  tenantHint?: string | null;
  channel: MessageChannel;
  recipient?: string | null;
  templateType?: string | null;
  body?: string | null;
  workOrderId?: string | null;
  claimId?: string | null;
  invoiceId?: string | null;
  attachmentUrl?: string | null;
}) {
  const logical = [
    args.tenantHint || "tenant",
    args.channel,
    args.recipient || "",
    args.templateType || "general",
    args.workOrderId || "",
    args.claimId || "",
    args.invoiceId || "",
    args.attachmentUrl || "",
    stableHash(args.body || ""),
  ].join("|");
  return stableHash(logical);
}

export async function sendUnifiedMessage(args: SendUnifiedMessageArgs): Promise<SendUnifiedMessageResult> {
  const recipientPhone = args.channel === "whatsapp" || args.channel === "phone"
    ? await normalizeRecipientPhone(args.recipientPhone)
    : "";
  if ((args.channel === "whatsapp" || args.channel === "phone") && !recipientPhone) {
    throw new Error(whatsAppText("رقم الهاتف غير صالح", "Invalid phone number"));
  }
  if (args.channel === "email" && !args.recipientEmail?.trim()) {
    throw new Error("البريد الإلكتروني مطلوب");
  }

  const firstAttachment = args.attachments?.[0];
  if (args.channel === "whatsapp" && !args.dryRun) {
    const intent = args.whatsapp;
    const scope = await readWhatsAppDispatchScope(intent?.tenantId).catch(cause => {
      const disabled = cause instanceof Error && cause.message === "WHATSAPP_DISABLED";
      throw Object.assign(new Error(disabled
        ? whatsAppText("واتساب معطّل لهذه الورشة.", "WhatsApp is disabled for this workshop.")
        : whatsAppText("تعذّر التحقق من طريقة إرسال واتساب. حدّث الصفحة وحاول مجددًا.", "Could not verify WhatsApp settings. Reload and try again.")),
      { code: disabled ? "WHATSAPP_DISABLED" : "WHATSAPP_MODE_UNAVAILABLE" });
    });
    if ((intent?.expectedMode && scope.mode !== intent.expectedMode)
      || (intent?.userId && scope.userId !== intent.userId) || (intent?.isCurrent && !intent.isCurrent())) {
      throw Object.assign(new Error(whatsAppText("تغيّرت طريقة الإرسال أو المسودة. حدّث الصفحة وراجع الرسالة.", "The sending method or draft changed. Reload and review the message.")), { code: "WHATSAPP_MODE_CHANGED" });
    }
    if (scope.mode === "manual") {
      if (firstAttachment || (args.messageType && args.messageType !== "text") || args.templateName) {
        throw new Error(whatsAppText("استخدم مشاركة الرابط لفتح المستند في واتساب.", "Use link sharing to open this document in WhatsApp."));
      }
      return handOffWhatsAppDraft({ tenantId: scope.tenantId, userId: scope.userId, phone: recipientPhone, text: args.body || "" }, intent);
    }
  }
  const idempotencyKey = args.idempotencyKey || buildMessageIdempotencyKey({
    channel: args.channel,
    recipient: recipientPhone || args.recipientEmail || "",
    templateType: args.templateType || args.templateName || "general",
    body: args.body || firstAttachment?.caption || "",
    workOrderId: args.workOrderId || null,
    claimId: args.claimId || null,
    invoiceId: args.invoiceId || null,
    attachmentUrl: firstAttachment?.url || firstAttachment?.storagePath || null,
  });

  const { data, error } = await supabase.functions.invoke("unified-message-send", {
    body: {
      channel: args.channel,
      body: args.body || firstAttachment?.caption || "",
      subject: args.subject,
      recipient_phone: recipientPhone,
      recipient_email: args.recipientEmail,
      template_type: args.templateType || args.templateName || "general",
      template_name: args.templateName,
      template_language: args.templateLanguage,
      template_components: args.templateComponents,
      message_type: args.messageType || (firstAttachment?.type === "image" ? "image" : firstAttachment ? "document" : "text"),
      idempotency_key: idempotencyKey,
      customer_id: args.customerId,
      vehicle_id: args.vehicleId,
      work_order_id: args.workOrderId,
      claim_id: args.claimId,
      invoice_id: args.invoiceId,
      short_link: args.shortLink,
      attachment: firstAttachment,
      attachments: args.attachments || [],
      call_result: args.callResult,
      call_notes: args.callNotes,
      follow_up_at: args.followUpAt,
      dry_run: args.dryRun,
    },
  });

  if (error || !data?.ok) {
    throw new Error(getFunctionErrorMessage(error, data));
  }
  return data as SendUnifiedMessageResult;
}

export function openWhatsAppDraft(args: { phone?: string | null; text: string }) {
  const cleaned = String(args.phone || "").replace(/\D/g, "");
  const url = cleaned
    ? `https://wa.me/${cleaned}?text=${encodeURIComponent(args.text)}`
    : `https://wa.me/?text=${encodeURIComponent(args.text)}`;
  window.open(url, "_blank", "noopener,noreferrer");
  return url;
}
