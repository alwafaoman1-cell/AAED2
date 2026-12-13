import { useMemo, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AlertTriangle, Copy, Eye, Link2, MessageCircle, Send, Truck, History, FileText, Package, BellRing, CreditCard, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import type { WorkOrder, NeededPart } from "@/lib/workOrdersStore";
import { isPartStillNeeded } from "@/lib/workOrdersStore";
import { suppliersStore, type Supplier } from "@/lib/suppliersStore";
import {
  buildPartsRequestMessage,
  buildSupplierPartsRequest,
  buildReadyForPickupMessage,
  buildPaymentFollowupMessage,
  buildCustomGreeting,
  sendWhatsAppAndLog,
} from "@/lib/partsWhatsApp";
import { isWhatsAppDraft, withWhatsAppWindow } from "@/lib/messaging/whatsappDraft";
import { useWhatsAppMode } from "@/lib/messaging/whatsappMode";
import {
  getWaLogsForOrder,
  subscribeWaLogs,
  deleteWaLog,
  WA_KIND_LABELS,
  type WaMessageLog,
} from "@/lib/waMessageLogStore";
import { useFeatures } from "@/contexts/featureContextState";
import { toE164 } from "@/lib/phoneUtils";
import { useSystemPreferences } from "@/lib/systemPreferences";
import { buildCustomerPortalUrl } from "@/lib/customerPortalTokens";
import { buildCustomerPortalInvitation } from "@/lib/customerPortalInvitation";
import { useWorkOrderPortalToken } from "@/hooks/useWorkOrderPortalToken";
import i18n from "@/i18n";

interface Props {
  order: WorkOrder | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** افتح على تبويب محدد */
  defaultTab?: "templates" | "suppliers" | "history";
}

type TemplateKey =
  | "parts_request"
  | "ready_for_pickup"
  | "payment_followup"
  | "tracking_link"
  | "signature_link"
  | "invoice_link"
  | "custom";

function appOrigin() {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

function buildTrackingLinkMessage(o: WorkOrder) {
  return buildCustomerPortalInvitation({ customerName: o.customer, vehicleMake: o.vehicleType,
    vehicleModel: o.model, vehicleYear: o.year, url: buildCustomerPortalUrl(o.trackingToken) }, i18n.language.startsWith("en") ? "en" : "ar");
}

const buildSignatureLinkMessage = buildTrackingLinkMessage;

function buildInvoiceLinkMessage(o: WorkOrder) {
  const link = `${appOrigin()}/sales/invoices/new?fromWorkOrder=${encodeURIComponent(o.id)}`;
  return [
    `مرحباً ${o.customer || ""}`,
    `تم تجهيز رابط الفاتورة/المتابعة لأمر العمل ${o.displayNumber || o.id}:`,
    link,
    "إذا احتجتم أي توضيح نحن في خدمتكم.",
  ].join("\n");
}

const TEMPLATES: { key: TemplateKey; label: string; icon: any; build: (o: WorkOrder) => string; kind: any }[] = [
  { key: "parts_request", label: "طلب قطع غيار", icon: Package, build: buildPartsRequestMessage, kind: "parts_request" },
  { key: "ready_for_pickup", label: "إشعار جاهزية السيارة", icon: BellRing, build: buildReadyForPickupMessage, kind: "ready_for_pickup" },
  { key: "payment_followup", label: "متابعة دفع/فاتورة", icon: CreditCard, build: buildPaymentFollowupMessage, kind: "payment_followup" },
  { key: "custom", label: "رسالة مخصصة", icon: Pencil, build: buildCustomGreeting, kind: "custom" },
];

const LINK_TEMPLATES: { key: TemplateKey; label: string; icon: any; build: (o: WorkOrder) => string; kind: any }[] = [
  { key: "tracking_link", label: "رابط متابعة السيارة", icon: Link2, build: buildTrackingLinkMessage, kind: "custom" },
  { key: "signature_link", label: "رابط التوقيع", icon: FileText, build: buildSignatureLinkMessage, kind: "custom" },
  { key: "invoice_link", label: "رابط الفاتورة", icon: CreditCard, build: buildInvoiceLinkMessage, kind: "payment_followup" },
];

const ALL_TEMPLATES = [...TEMPLATES, ...LINK_TEMPLATES];

export default function WhatsAppCenter({ order, open, onOpenChange, defaultTab = "templates" }: Props) {
  const { isEnabled } = useFeatures();
  const mode = useWhatsAppMode();
  const { preferences } = useSystemPreferences();
  const { i18n: translation } = useTranslation(); const en = translation.language.startsWith("en");
  const portal = useWorkOrderPortalToken(order?.cloudId || "");
  const [tab, setTab] = useState<string>(defaultTab);
  const [activeTpl, setActiveTpl] = useState<TemplateKey>("parts_request");
  const [draft, setDraft] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [openingChat, setOpeningChat] = useState(false);
  const pendingChat = useRef(false);
  const currentDraft = useRef("");
  const reviewKey = JSON.stringify([open, order?.cloudId, order?.id, activeTpl, recipientPhone, draft, mode]);
  currentDraft.current = reviewKey;
  useEffect(() => {
    currentDraft.current = reviewKey;
    return () => { currentDraft.current = ""; };
  }, [reviewKey]);
  const [logs, setLogs] = useState<WaMessageLog[]>([]);

  // Suppliers tab
  const [selectedSuppliers, setSelectedSuppliers] = useState<Set<string>>(new Set());
  const [selectedParts, setSelectedParts] = useState<Set<string>>(new Set());
  const [supplierSearch, setSupplierSearch] = useState("");
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => suppliersStore.getAll());

  // sync template draft when order or template changes
  useEffect(() => {
    if (!order) return;
    const tpl = ALL_TEMPLATES.find((t) => t.key === activeTpl);
    // Legacy trackingToken is never a fallback for the protected portal.
    if (tpl) setDraft(tpl.build(activeTpl === "tracking_link" || activeTpl === "signature_link" ? { ...order, trackingToken: portal.data?.token } : order));
  }, [order, activeTpl, open, portal.data?.token, translation.language]);

  useEffect(() => {
    if (!order) return;
    setRecipientPhone(toE164(order.phone, preferences.defaultCountryCode));
  }, [order, open, preferences.defaultCountryCode]);

  // load logs + subscribe
  useEffect(() => {
    if (!order) return;
    const refresh = () => setLogs(getWaLogsForOrder(order.id));
    refresh();
    return subscribeWaLogs(refresh);
  }, [order, open]);

  // suppliers subscription
  useEffect(() => {
    return suppliersStore.subscribe(() => setSuppliers(suppliersStore.getAll()));
  }, []);

  // reset suppliers selection when dialog opens
  useEffect(() => {
    if (open && order) {
      const stillNeeded = (order.partsNeeded || []).filter(isPartStillNeeded);
      setSelectedParts(new Set(stillNeeded.map((p) => p.id)));
      setSelectedSuppliers(new Set());
      setTab(defaultTab);
    }
  }, [open, order, defaultTab]);

  if (!order) return null;

  const partsForSupplier: NeededPart[] = (order.partsNeeded || []).filter((p) => selectedParts.has(p.id));
  const normalizedRecipientPhone = toE164(recipientPhone || order.phone, preferences.defaultCountryCode);
  const whatsappEnabled = isEnabled("whatsapp");
  const isPortalTemplate = activeTpl === "tracking_link" || activeTpl === "signature_link";
  const preparePortalLabel = portal.creating ? (en ? "Preparing…" : "جارٍ التجهيز…") : (en ? "Prepare customer portal link" : "تجهيز رابط بوابة العميل");
  const filteredSuppliers = suppliers.filter(
    (s) => !supplierSearch.trim() || s.name.includes(supplierSearch) || (s.notes || "").includes(supplierSearch)
  );

  function toggleSet(set: Set<string>, id: string, setter: (s: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  }

  async function handleSendTemplate() {
    if (pendingChat.current) return;
    if (!whatsappEnabled) {
      toast.error("واتساب غير مفعل لهذه الورشة");
      return;
    }
    if (!draft.trim()) {
      toast.error("النص فارغ");
      return;
    }
    if (!normalizedRecipientPhone) {
      toast.error("أدخل رقم المستلم قبل الإرسال");
      return;
    }
    const tpl = ALL_TEMPLATES.find((t) => t.key === activeTpl);
    pendingChat.current = true;
    setOpeningChat(true);
    try {
      const result = await withWhatsAppWindow(mode, async intent => {
        intent.isCurrent = () => currentDraft.current === reviewKey;
        if (isPortalTemplate) {
          const result = await portal.refetch(); const info = result.data;
          if (result.error || !info?.token || info.enabled === false || (info.expires_at && !(Date.parse(info.expires_at) > Date.now()))
            || !draft.includes(buildCustomerPortalUrl(info.token))) {
            throw new Error(en ? "Prepare and review the active customer portal link before sending" : "جهّز رابط بوابة العميل المتاح وراجعه قبل الإرسال");
          }
        }
        return sendWhatsAppAndLog({
          intent, message: draft, phone: normalizedRecipientPhone, workOrderId: order!.id,
          kind: tpl?.kind || "custom", recipientName: order!.customer, recipientType: "customer",
        });
      });
      if (!isWhatsAppDraft(result)) toast.success(en ? "Message sent and logged" : "تم إرسال الرسالة وتسجيلها");
    } catch (error: any) {
      toast.error(error?.message || (en ? "Failed to send the message" : "فشل إرسال الرسالة"));
    } finally {
      pendingChat.current = false;
      setOpeningChat(false);
    }
  }

  async function handlePreparePortal() {
    try {
      const info = await portal.ensure();
      if (info.enabled === false || (info.expires_at && !(Date.parse(info.expires_at) > Date.now()))) throw new Error(en ? "The customer portal is unavailable" : "بوابة العميل غير متاحة");
      setDraft(buildTrackingLinkMessage({ ...order!, trackingToken: info.token }));
    } catch (error) { toast.error(error instanceof Error ? error.message : en ? "Customer portal could not be prepared" : "تعذر تجهيز بوابة العميل"); }
  }

  async function handleSendToSuppliers() {
    if (!whatsappEnabled) {
      toast.error("واتساب غير مفعل لهذه الورشة");
      return;
    }
    if (selectedSuppliers.size === 0) {
      toast.error("اختر مورداً واحداً على الأقل");
      return;
    }
    if (partsForSupplier.length === 0) {
      toast.error("اختر قطعة واحدة على الأقل");
      return;
    }
    const targets = suppliers.filter((s) => selectedSuppliers.has(s.id));
    const partsList = partsForSupplier.map((p) => ({ name: p.name, quantity: p.quantity, notes: p.notes }));

    try {
      const results = await Promise.allSettled(targets.map(async (sup) => {
        const msg = buildSupplierPartsRequest({
          supplierName: sup.name,
          parts: partsList,
          workOrder: order!,
        });
        return sendWhatsAppAndLog({
          expectedMode: mode,
          message: msg,
          phone: sup.phone,
          workOrderId: order!.id,
          kind: "parts_request_supplier",
          recipientName: sup.name,
          recipientType: "supplier",
        });
      }));
      const sent = results.filter(result => result.status === "fulfilled" && !isWhatsAppDraft(result.value)
        && ["sent", "delivered", "read"].includes(result.value.status || "")).length;
      const failed = results.filter(result => result.status === "rejected");
      if (sent) toast.success(en ? `Sent and logged ${sent} supplier messages` : `تم إرسال ${sent} رسالة وتسجيلها`);
      if (failed.length) toast.error(en ? `Could not process ${failed.length} supplier messages` : `تعذّرت معالجة ${failed.length} من رسائل الموردين`,
        { description: failed[0].reason?.message });
    } catch (error: any) {
      toast.error(error?.message || "تعذر إرسال رسائل الموردين");
    }
  }

  async function handleResendLog(log: WaMessageLog) {
    if (!whatsappEnabled) {
      toast.error("واتساب غير مفعل لهذه الورشة");
      return;
    }
    try {
      const result = await sendWhatsAppAndLog({
        expectedMode: mode,
        message: log.fullText,
        phone: log.recipientPhone,
        workOrderId: order!.id,
        kind: log.kind,
        recipientName: log.recipientName,
        recipientType: log.recipientType === "insurance" ? "other" : log.recipientType,
      });
      if (!isWhatsAppDraft(result)) toast.success(en ? `Resent to ${log.recipientName}` : `تمت إعادة الإرسال إلى ${log.recipientName}`);
    } catch (error: any) {
      toast.error(error?.message || "تعذرت إعادة الإرسال");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden bg-card border-border flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <MessageCircle size={18} className="text-success" />
            مركز واتساب — {order.id}
            <span className="text-xs text-muted-foreground font-normal">({order.customer})</span>
          </DialogTitle>
        </DialogHeader>

        {whatsappEnabled && mode === "manual" && (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
            {en ? "Review the prepared message and press Send in WhatsApp to confirm."
              : "تفتح الرسالة جاهزة في واتساب. راجعها واضغط «إرسال» هناك للتأكيد."}
          </p>
        )}
        {!whatsappEnabled && (
          <div className="rounded-lg border border-warning/35 bg-warning/10 p-3 text-xs text-warning flex items-start gap-2">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            <span>واتساب غير مفعل حالياً لهذه الورشة. يمكن تجهيز الرسائل ومعاينتها، لكن الإرسال متوقف حتى تفعيل الميزة والتكامل.</span>
          </div>
        )}

        <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden">
          <TabsList className="grid grid-cols-3 w-full bg-secondary">
            <TabsTrigger value="templates" className="gap-1.5 text-xs">
              <FileText size={14} /> قوالب جاهزة
            </TabsTrigger>
            <TabsTrigger value="suppliers" className="gap-1.5 text-xs">
              <Truck size={14} /> إرسال للموردين
              {selectedSuppliers.size > 0 && (
                <span className="bg-primary/20 text-primary rounded-full px-1.5 text-[10px]">{selectedSuppliers.size}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5 text-xs">
              <History size={14} /> السجل
              {logs.length > 0 && <span className="bg-info/20 text-info rounded-full px-1.5 text-[10px]">{logs.length}</span>}
            </TabsTrigger>
          </TabsList>

          {/* ===== Templates ===== */}
          <TabsContent value="templates" className="flex-1 overflow-y-auto mt-3 space-y-3">
            {isPortalTemplate && <Button type="button" variant="outline" disabled={!order.cloudId || portal.creating} onClick={handlePreparePortal}>{preparePortalLabel}</Button>}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {ALL_TEMPLATES.map((t) => {
                const Icon = t.icon;
                const active = activeTpl === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setActiveTpl(t.key)}
                    className={`flex flex-col items-center gap-1 p-3 rounded-lg border text-xs transition-all ${
                      active
                        ? "bg-primary/10 border-primary text-primary"
                        : "bg-secondary/30 border-border text-muted-foreground hover:border-primary/40"
                    }`}
                  >
                    <Icon size={18} />
                    <span className="text-center leading-tight">{t.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid gap-3 lg:grid-cols-[260px_1fr]">
              <div className="rounded-lg border border-border bg-secondary/20 p-3 space-y-2">
                <label className="text-xs font-medium text-muted-foreground">رقم المستلم</label>
                <Input
                  value={recipientPhone}
                  onChange={(e) => setRecipientPhone(e.target.value)}
                  onBlur={() => setRecipientPhone(toE164(recipientPhone, preferences.defaultCountryCode))}
                  placeholder={`+${preferences.defaultCountryCode}`}
                  dir="ltr"
                  className="bg-card border-border font-mono"
                />
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => setRecipientPhone(toE164(order.phone, preferences.defaultCountryCode))}
                  >
                    رقم العميل
                  </Button>
                  {logs.slice(0, 3).map((log) => (
                    <Button
                      key={log.id}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-[11px] font-mono"
                      onClick={() => setRecipientPhone(toE164(log.recipientPhone, preferences.defaultCountryCode))}
                    >
                      {log.recipientPhone}
                    </Button>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  الرقم النهائي: <span dir="ltr" className="font-mono">{normalizedRecipientPhone || "—"}</span>
                </p>
              </div>

              <div className="rounded-lg border border-info/25 bg-info/5 p-3">
                <p className="text-xs font-semibold text-info flex items-center gap-1.5 mb-2">
                  <Eye size={13} /> معاينة قبل الإرسال
                </p>
                <div className="rounded-lg bg-card border border-border p-3 text-sm whitespace-pre-wrap min-h-[92px]" dir="auto">
                  {draft || "اكتب الرسالة أو اختر قالباً لعرض المعاينة هنا."}
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span>{draft.length} حرف · المستلم: <span dir="ltr">{normalizedRecipientPhone || "—"}</span></span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 text-[11px]"
                    onClick={() => {
                      void navigator.clipboard?.writeText(draft);
                      toast.success("تم نسخ نص الرسالة");
                    }}
                  >
                    <Copy size={12} /> نسخ
                  </Button>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                نص الرسالة (يمكنك تعديله قبل الإرسال)
              </label>
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={9}
                className="bg-secondary border-border text-sm font-mono leading-relaxed"
                dir="auto"
              />
              <p className="text-[10px] text-muted-foreground">
                {draft.length} حرف · سيُرسل إلى {order.customer} ({normalizedRecipientPhone || "بدون رقم"})
              </p>
            </div>

            <Button
              onClick={handleSendTemplate}
              disabled={openingChat || !whatsappEnabled || !normalizedRecipientPhone || !draft.trim() || (isPortalTemplate && !portal.data?.token)}
              className="w-full gap-2 gradient-gold text-primary-foreground disabled:opacity-50"
            >
              <Send size={14} /> {mode === "manual" ? (en ? "Open in WhatsApp" : "فتح الرسالة في واتساب")
                : (en ? "Send and log message" : "إرسال عبر Edge Function وتسجيل الرسالة")}
            </Button>
          </TabsContent>

          {/* ===== Suppliers ===== */}
          <TabsContent value="suppliers" className="flex-1 overflow-y-auto mt-3 space-y-3">
            {/* Parts selection */}
            <div className="border border-border rounded-lg p-3 bg-secondary/20">
              <p className="text-xs font-semibold text-foreground mb-2 flex items-center gap-1.5">
                <Package size={12} className="text-info" /> القطع المراد طلبها ({selectedParts.size}/{(order.partsNeeded || []).length})
              </p>
              {(order.partsNeeded || []).length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">لا توجد قطع مطلوبة في هذا الأمر.</p>
              ) : (
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  {(order.partsNeeded || []).map((p) => (
                    <label
                      key={p.id}
                      className="flex items-center gap-2 text-xs p-1.5 rounded hover:bg-card cursor-pointer"
                    >
                      <Checkbox
                        checked={selectedParts.has(p.id)}
                        onCheckedChange={() => toggleSet(selectedParts, p.id, setSelectedParts)}
                      />
                      <span className="flex-1 text-foreground">
                        {p.name || "(بدون اسم)"} <span className="text-muted-foreground">× {p.quantity}</span>
                      </span>
                      {p.notes && <span className="text-[10px] text-muted-foreground">{p.notes}</span>}
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Supplier picker */}
            <div className="border border-border rounded-lg p-3">
              <div className="flex items-center justify-between mb-2 gap-2">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Truck size={12} className="text-warning" /> الموردون ({selectedSuppliers.size} مختار)
                </p>
                <Input
                  value={supplierSearch}
                  onChange={(e) => setSupplierSearch(e.target.value)}
                  placeholder="بحث..."
                  className="h-7 max-w-[180px] bg-secondary border-border text-xs"
                />
              </div>
              {suppliers.length === 0 ? (
                <p className="text-xs text-muted-foreground py-3 text-center">
                  لا يوجد موردون مسجلون. أضف موردين من صفحة المشتريات.
                </p>
              ) : (
                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {filteredSuppliers.map((s) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-2 text-xs p-2 rounded hover:bg-secondary/40 cursor-pointer border border-transparent hover:border-border"
                    >
                      <Checkbox
                        checked={selectedSuppliers.has(s.id)}
                        onCheckedChange={() => toggleSet(selectedSuppliers, s.id, setSelectedSuppliers)}
                      />
                      <div className="flex-1">
                        <p className="text-foreground font-medium">{s.name}</p>
                        <p className="text-[10px] text-muted-foreground font-mono">
                          {s.phone || "بدون رقم"} {s.notes ? `· ${s.notes}` : ""}
                        </p>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <Button
              onClick={handleSendToSuppliers}
              disabled={!whatsappEnabled || selectedSuppliers.size === 0 || partsForSupplier.length === 0}
              className="w-full gap-2 gradient-gold text-primary-foreground disabled:opacity-50"
            >
              <Send size={14} />
              {mode === "manual" ? (en ? "Prepare supplier messages" : "تجهيز رسائل الموردين")
                : (en ? "Send to suppliers" : "إرسال للموردين")} ({selectedSuppliers.size})
            </Button>
            {mode === "manual" && <p className="text-xs text-muted-foreground text-center">
              {en ? "Confirm each supplier’s message separately in WhatsApp." : "أكّد إرسال كل رسالة للمورد في واتساب على حدة."}
            </p>}
          </TabsContent>

          {/* ===== History ===== */}
          <TabsContent value="history" className="flex-1 overflow-y-auto mt-3">
            {logs.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-12">
                لم تُرسل أي رسائل واتساب لهذا الأمر بعد.
              </p>
            ) : (
              <ScrollArea className="max-h-[55vh]">
                <ul className="space-y-2">
                  {logs.map((l) => (
                    <li
                      key={l.id}
                      className="border border-border rounded-lg p-3 bg-secondary/20 hover:bg-secondary/40 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-semibold text-foreground flex items-center gap-2 flex-wrap">
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded ${
                                l.recipientType === "supplier"
                                  ? "bg-warning/15 text-warning"
                                  : l.recipientType === "customer"
                                  ? "bg-info/15 text-info"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {WA_KIND_LABELS[l.kind]}
                            </span>
                            <span>{l.recipientName}</span>
                            <span className="text-[10px] text-muted-foreground font-mono font-normal">
                              {l.recipientPhone}
                            </span>
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {new Date(l.sentAt).toLocaleString("ar-SA")}
                          </p>
                        </div>
                        <div className="flex gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-success hover:bg-success/10"
                            onClick={() => handleResendLog(l)}
                            title="إعادة إرسال"
                          >
                            <Send size={12} />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-destructive hover:bg-destructive/10"
                            onClick={() => deleteWaLog(l.id)}
                            title="حذف من السجل"
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap line-clamp-3 font-mono leading-relaxed">
                        {l.preview}
                        {l.fullText.length > l.preview.length && "..."}
                      </p>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
