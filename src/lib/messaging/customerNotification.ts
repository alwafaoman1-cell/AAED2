import { supabase } from "@/integrations/supabase/client";
import { sendUnifiedMessage } from "./messagingService";
import type { WhatsAppMode } from "./whatsappMode";
import { isWhatsAppDraft, whatsAppText, type WhatsAppIntent } from "./whatsappDraft";

type Snapshot = { channel: string; body: string; recipient: string | null; job_order_id: string | null };

/** Read the saved recipient again before a staff-initiated dispatch. The old
 * notification endpoint stamped a WhatsApp link as sent on creation. */
export async function dispatchSavedNotification(id: string, tenantId: string, mode: WhatsAppMode, expected?: Snapshot, intent?: WhatsAppIntent) {
  const { data: row, error } = await supabase.from("customer_notifications")
    .select("id,tenant_id,channel,recipient,body,job_order_id,customer_id,event_type,updated_at")
    .eq("id", id).eq("tenant_id", tenantId).maybeSingle();
  if (error || !row || row.tenant_id !== tenantId || row.id !== id || (expected && (row.body !== expected.body
    || row.channel !== expected.channel || row.recipient !== expected.recipient || row.job_order_id !== expected.job_order_id))) {
    throw new Error(whatsAppText("تعذّر تأكيد بيانات الإشعار. حدّث الصفحة.", "Refresh to verify this notification."));
  }
  if (row.channel !== "whatsapp") {
    const { data, error: failed } = await supabase.functions.invoke("send-customer-notification", { body: { notification_id: id } });
    if (failed || !data?.ok || data.wa_url) throw new Error(whatsAppText("لم يتأكد الإرسال.", "Sending was not confirmed."));
    return { ok: true, status: "sent" };
  }
  const result = await sendUnifiedMessage({
    channel: "whatsapp", recipientPhone: row.recipient || "", body: row.body,
    whatsapp: Object.assign(intent || {}, { tenantId, expectedMode: mode }),
    workOrderId: row.job_order_id, customerId: row.customer_id,
    templateType: row.event_type, idempotencyKey: "customer-notification:" + row.id,
  });
  if (isWhatsAppDraft(result)) return result;
  if (!result.ok || !["sent", "delivered", "read"].includes(result.status || "")) {
    throw new Error(whatsAppText("لم يتأكد الإرسال بعد. راجع سجل الرسائل.", "Sending is not confirmed yet. Check the message history."));
  }
  const { data: saved, error: updateError } = await supabase.from("customer_notifications")
    .update({ status: "sent", sent_at: new Date().toISOString(), error: null })
    .eq("id", id).eq("tenant_id", tenantId).eq("updated_at", row.updated_at).select("id").maybeSingle();
  if (updateError || saved?.id !== id) {
    throw new Error(whatsAppText("قبل المزوّد الرسالة وتعذّر تحديث الإشعار. راجع السجل قبل إعادة الإرسال.",
      "Provider accepted the message but notification status could not be updated. Check the history before retrying."));
  }
  return result;
}
