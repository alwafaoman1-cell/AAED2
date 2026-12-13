import { useEffect, useState } from "react";
import { ExternalLink, MessageCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/useAuth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { registerWhatsAppFallback, type ManualWhatsAppDraft } from "@/lib/messaging/whatsappDraft";

/** In-memory handoff for browsers that block an automatic tab, or for a
 * batch. A new chat opens only on a direct click by the same signed-in user. */
export default function WhatsAppDraftDialog() {
  const { profile } = useAuth();
  const tenantId = profile?.tenant_id;
  const userId = profile?.user_id;
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const [pending, setPending] = useState<ManualWhatsAppDraft[]>([]);
  useEffect(() => {
    setPending([]);
    if (!tenantId || !userId) return;
    return registerWhatsAppFallback(draft => {
      if (draft.userId !== userId || draft.tenantId !== tenantId) return false;
      setPending(rows => [...rows.filter(row => row.url !== draft.url && row.expires > Date.now()), draft]);
      return true;
    });
  }, [tenantId, userId]);
  const expiry = pending[0]?.expires;
  useEffect(() => {
    if (!expiry) return;
    const timer = window.setTimeout(() => setPending(rows => rows.filter(row => row.expires > Date.now())), Math.max(0, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiry]);
  if (!pending.length || pending[0].userId !== userId || pending[0].tenantId !== tenantId) return null;
  return <Dialog open onOpenChange={open => { if (!open) setPending([]); }}>
    <DialogContent layout="safe" dir={en ? "ltr" : "rtl"} className="max-h-[85dvh] max-w-lg gap-4 p-5">
      <DialogHeader className="pe-8">
        <DialogTitle className="flex items-center gap-2 text-start">
          <MessageCircle className="size-5 text-emerald-600" />{en ? "WhatsApp drafts" : "مسودات واتساب"} ({pending.length})
        </DialogTitle>
        <DialogDescription className="text-start leading-6">{en
          ? "Open each chat, review the message and press Send in WhatsApp. Nothing has been sent yet."
          : "افتح كل محادثة وراجع الرسالة واضغط إرسال داخل واتساب. لم تُرسل المسودات بعد."}</DialogDescription>
      </DialogHeader>
      {pending.map((draft, index) => <div key={draft.expires + "-" + index} className="min-w-0 space-y-3 rounded-xl border p-3">
        <bdi dir="ltr" className="font-semibold">+{draft.phone}</bdi>
        <p dir="auto" className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6">{draft.text}</p>
        <Button asChild className="min-h-11 w-full gap-2 bg-emerald-700 text-white hover:bg-emerald-800">
          <a href={draft.url} target="_blank" rel="noopener noreferrer" onClick={event => {
            if (draft.expires <= Date.now()) event.preventDefault();
            setPending(rows => rows.filter(item => item !== draft));
          }}>{en ? "Open WhatsApp" : "فتح واتساب"} <ExternalLink className="size-4" /></a>
        </Button>
      </div>)}
      <Button variant="outline" className="min-h-11" onClick={() => setPending([])}>{en ? "Close" : "إغلاق"}</Button>
    </DialogContent>
  </Dialog>;
}
