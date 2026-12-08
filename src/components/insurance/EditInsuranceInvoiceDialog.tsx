// محرر فاتورة تأمين قابلة للتعديل. التحصيل يُسجّل حصراً كسند دفعة مستقل.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ResponsiveDialog,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  useCorrectInsuranceInvoiceSameNumber,
  useCorrectHistoricalInsuranceInvoiceNumber,
  useCorrectIssuedInsuranceInvoiceNumber,
  useInsuranceInvoiceCorrectionContext,
  useInsuranceInvoiceSameNumberContext,
  useReplaceInsuranceInvoice,
  useUpdateInsuranceInvoice,
  type InsuranceInvoice,
  type InsuranceInvoiceCorrectionReplacement,
  type InsuranceInvoiceInsert,
} from "@/hooks/useInsuranceInvoices";
import { useInvoiceNumberCorrectionWindow } from "@/hooks/useInvoiceNumberCorrectionWindow";
import { isInvoiceNumberCorrectionOpen } from "@/lib/invoiceNumberCorrection";
import { insuranceInvoiceCorrectionMessage, toBaiza, type ReplacementItem } from "@/lib/insuranceInvoiceCorrection";
import { InsuranceInvoiceAmendmentHistory } from "./InsuranceInvoiceAmendmentHistory";
import { InsuranceInvoiceReplacementForm } from "./InsuranceInvoiceReplacementForm";

const VAT_RATE = 0.05;

interface ItemRow {
  description: string;
  quantity: number;
  unit_price: number;
}

interface Props {
  invoice: InsuranceInvoice | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

type CorrectionForm = { mode: "replacement" | "amend" }
  | { mode: "reverse"; replacement: InsuranceInvoiceCorrectionReplacement };

export default function EditInsuranceInvoiceDialog({ invoice, open, onOpenChange }: Props) {
  const { hasRole, user } = useAuth();
  const { i18n } = useTranslation();
  const isAr = i18n.language.startsWith("ar");
  const text = (ar: string, en: string) => isAr ? ar : en;
  const update = useUpdateInsuranceInvoice();
  const correctNumber = useCorrectHistoricalInsuranceInvoiceNumber();
  const correctIssuedNumber = useCorrectIssuedInsuranceInvoiceNumber();
  const correctionWindow = useInvoiceNumberCorrectionWindow(open && !!invoice);
  const correctionContext = useInsuranceInvoiceCorrectionContext(open ? invoice?.id : undefined);
  const sameNumberContext = useInsuranceInvoiceSameNumberContext(open ? invoice?.id : undefined);
  const replacement = useReplaceInsuranceInvoice();
  const sameNumberCorrection = useCorrectInsuranceInvoiceSameNumber();
  const [correctionForm, setCorrectionForm] = useState<CorrectionForm | null>(null);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [numberChangeReason, setNumberChangeReason] = useState("");
  const [otherFieldsEdited, setOtherFieldsEdited] = useState(false);
  const [lineItemsEdited, setLineItemsEdited] = useState(false);
  const [invoiceDate, setInvoiceDate] = useState("");
  const [dateChangeReason, setDateChangeReason] = useState("");
  const [lpo, setLpo] = useState("");
  const [notes, setNotes] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [status, setStatus] = useState<InsuranceInvoice["status"]>("issued");

  useEffect(() => {
    setCorrectionForm(null);
    if (!invoice) return;
    const initial = (invoice.items as any[] | null);
    if (Array.isArray(initial) && initial.length) {
      setItems(initial.map((it) => ({
        description: String(it.description ?? ""),
        quantity: Number(it.quantity) || 1,
        unit_price: Number(it.unit_price) || 0,
      })));
    } else {
      // تهيئة بنود افتراضية من المجاميع المحفوظة
      setItems([{
        description: isAr ? "خدمات إصلاح بموجب المطالبة" : "Repair services under the claim",
        quantity: 1,
        unit_price: Number(invoice.subtotal) || 0,
      }]);
    }
    setInvoiceNumber(invoice.invoice_number || "");
    setNumberChangeReason("");
    setOtherFieldsEdited(false);
    setLineItemsEdited(false);
    setInvoiceDate(invoice.invoice_date || invoice.issued_at?.slice(0, 10) || new Date().toISOString().slice(0, 10));
    setDateChangeReason("");
    setLpo(invoice.lpo_number || "");
    setNotes(invoice.notes || "");
    setDueDate(invoice.due_date || "");
    setStatus(invoice.status);
  }, [invoice, open, isAr]);

  const currentContext = correctionContext.isError ? undefined : correctionContext.data;
  const sameContext = sameNumberContext.isError ? undefined : sameNumberContext.data;
  const sameMode = sameContext?.mode ?? null;
  const candidateReplacement = sameContext?.replacement;
  const amendmentHistory = sameNumberContext.data?.amendments ?? [];
  const canReplace = currentContext?.can_replace === true && !sameNumberContext.isPending && !sameMode && !amendmentHistory.length;
  const allowLegacyBillingEdit = currentContext?.is_locked === false && !sameMode && !amendmentHistory.length;
  const recordedItems = Array.isArray(invoice?.items) ? invoice.items.filter((item) => !!item) : [];
  const isReplacementForm = correctionForm?.mode === "replacement";
  const formContext = isReplacementForm ? currentContext : sameContext;
  const formQuery = isReplacementForm ? correctionContext : sameNumberContext;
  const correctionMutation = isReplacementForm ? replacement : sameNumberCorrection;
  const restoreFrom = correctionForm?.mode === "reverse" ? correctionForm.replacement : null;
  const replacementChanged = !!restoreFrom && (sameContext?.replacement?.id !== restoreFrom.id
    || sameContext.replacement?.updated_at !== restoreFrom.updated_at);
  const canSubmitCorrection = isReplacementForm ? canReplace : !!sameMode && correctionForm?.mode === sameMode && !replacementChanged;
  const formProblem = correctionMutation.error ?? formContext?.reason
    ?? (replacementChanged ? "INSURANCE_INVOICE_CORRECTION_STALE" : null);
  const approvedSubtotal = formContext?.subtotal == null ? null : toBaiza(formContext.subtotal);
  const editedSubtotal = items.reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0);
  const subtotal = allowLegacyBillingEdit && lineItemsEdited ? editedSubtotal : Number(invoice?.subtotal ?? 0);
  const vat = allowLegacyBillingEdit && lineItemsEdited ? subtotal * VAT_RATE : Number(invoice?.vat ?? 0);
  const total = allowLegacyBillingEdit && lineItemsEdited ? subtotal + vat : Number(invoice?.total ?? 0);
  const originalInvoiceDate = invoice?.invoice_date || invoice?.issued_at?.slice(0, 10) || "";
  const invoiceDateChanged = !!invoice && invoiceDate !== originalInvoiceDate;
  const canChangeIssuedDate = hasRole("admin");
  const canCorrectHistoricalNumber = hasRole("admin")
    && /^\d+$/.test(invoice?.invoice_number || "")
    && isInvoiceNumberCorrectionOpen(correctionWindow.data);
  const canCorrectIssuedNumber = hasRole("admin")
    && /^INV-\d{2}-\d{6,}$/.test(invoice?.invoice_number || "")
    && isInvoiceNumberCorrectionOpen(correctionWindow.data);
  const canCorrectNumber = canCorrectHistoricalNumber || canCorrectIssuedNumber;
  const invoiceNumberChanged = !!invoice && invoiceNumber.trim() !== invoice.invoice_number;
  const saving = update.isPending || correctNumber.isPending || correctIssuedNumber.isPending;
  const correctionPending = replacement.isPending || sameNumberCorrection.isPending;
  const correctionBlockedByEdits = saving || otherFieldsEdited || invoiceNumberChanged;
  const sameNumberUnavailable = (invoice?.status === "cancelled" || amendmentHistory.length > 0)
    && sameContext?.reason && sameContext.reason !== "INSURANCE_INVOICE_CORRECTION_NOT_ELIGIBLE";

  const addRow = () => {
    setOtherFieldsEdited(true);
    setLineItemsEdited(true);
    setItems((prev) => [...prev, { description: "", quantity: 1, unit_price: 0 }]);
  };
  const removeRow = (i: number) => {
    setOtherFieldsEdited(true);
    setLineItemsEdited(true);
    setItems((prev) => prev.filter((_, idx) => idx !== i));
  };
  const updateRow = (i: number, patch: Partial<ItemRow>) => {
    setOtherFieldsEdited(true);
    setLineItemsEdited(true);
    setItems((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };

  const handleSave = async () => {
    if (!invoice) return;
    if (invoiceNumberChanged) {
      if (!canCorrectNumber) {
        toast.error(isAr ? "افتح فترة تصحيح الأرقام من الإعدادات أولًا." : "Enable the temporary correction window in Settings first.");
        return;
      }
      if (otherFieldsEdited) {
        toast.error(text(
          "صحح الرقم منفصلًا عن بقية التعديلات. احفظ بقية التعديلات أولًا ثم افتح الفاتورة مجددًا.",
          "Save the other edits and reopen the invoice before correcting its number.",
        ));
        return;
      }
      if (numberChangeReason.trim().length < 4) {
        toast.error(text("أدخل سبب تصحيح رقم الفاتورة قبل الحفظ.", "Enter the reason for correcting the invoice number."));
        return;
      }
      try {
        const correction = {
          id: invoice.id,
          oldNumber: invoice.invoice_number,
          newNumber: invoiceNumber.trim(),
          reason: numberChangeReason.trim(),
        };
        if (canCorrectHistoricalNumber) {
          await correctNumber.mutateAsync(correction);
        } else {
          await correctIssuedNumber.mutateAsync(correction);
        }
        onOpenChange(false);
      } catch {
        // The mutation displays the database error; do not show a false success.
      }
      return;
    }
    const cleaned = items.filter((it) => it.description.trim() && (Number(it.quantity) || 0) > 0);
    if (lineItemsEdited && !allowLegacyBillingEdit) {
      toast.error(text("استخدم مسار تصحيح البنود والأسعار.", "Use the items and prices correction action."));
      return;
    }
    if (lineItemsEdited && !cleaned.length) {
      toast.error(text("أضف بندًا واحدًا على الأقل.", "Add at least one invoice item."));
      return;
    }
    const trimmedNumber = invoiceNumber.trim();
    if (!trimmedNumber) {
      toast.error(text("رقم الفاتورة مطلوب.", "An invoice number is required."));
      return;
    }
    if (invoiceDateChanged && !invoiceDate) {
      toast.error(text("تاريخ إصدار الفاتورة الضريبية مطلوب.", "An invoice issue date is required."));
      return;
    }
    const parsedDate = new Date(`${invoiceDate}T12:00:00`);
    if (invoiceDateChanged && Number.isNaN(parsedDate.getTime())) {
      toast.error(text("تاريخ إصدار الفاتورة غير صالح.", "The invoice issue date is invalid."));
      return;
    }
    const maxFutureDate = new Date();
    maxFutureDate.setDate(maxFutureDate.getDate() + 30);
    if (invoiceDateChanged && parsedDate > maxFutureDate) {
      toast.error(text("تاريخ إصدار الفاتورة بعيد جدًا في المستقبل.", "The invoice issue date is too far in the future."));
      return;
    }
    if (invoiceDateChanged && !canChangeIssuedDate) {
      toast.error(text("تعديل تاريخ فاتورة صادرة متاح للمدير.", "Only administrators can correct an issued invoice date."));
      return;
    }
    if (invoiceDateChanged && !dateChangeReason.trim()) {
      toast.error(text("أدخل سبب تغيير تاريخ إصدار الفاتورة.", "Enter the reason for changing the issue date."));
      return;
    }
    const updates: Partial<InsuranceInvoiceInsert> = {
      ...(invoiceDateChanged ? { invoice_date: invoiceDate } : {}),
      ...(allowLegacyBillingEdit && lineItemsEdited ? { items: cleaned, subtotal, vat, total } : {}),
      ...(allowLegacyBillingEdit && lpo !== (invoice.lpo_number || "") ? { lpo_number: lpo.trim() || null } : {}),
      ...(notes !== (invoice.notes || "") ? { notes: notes.trim() || null } : {}),
      ...(dueDate !== (invoice.due_date || "") ? { due_date: dueDate || null } : {}),
      ...(status !== invoice.status ? { status } : {}),
    };
    if (Object.keys(updates).length === 0) {
      onOpenChange(false);
      return;
    }
    try {
      await update.mutateAsync({
        id: invoice.id,
        updates,
      });
    } catch {
      return;
    }
    if (invoiceDateChanged) {
      await supabase.from("claim_audit_logs" as any).insert({
        tenant_id: invoice.tenant_id,
        claim_id: invoice.claim_id,
        user_id: user?.id || null,
        action: "insurance_invoice_date_changed",
        details: {
          invoice_id: invoice.id,
          invoice_number: invoice.invoice_number,
          old_invoice_date: originalInvoiceDate,
          new_invoice_date: invoiceDate,
          changed_by: user?.id || null,
          changed_at: new Date().toISOString(),
          reason: dateChangeReason.trim(),
        },
      } as any);
    }
    onOpenChange(false);
  };

  function openCorrection(form: CorrectionForm) {
    if (correctionPending || correctionBlockedByEdits) return;
    replacement.reset();
    sameNumberCorrection.reset();
    setCorrectionForm(form);
  }

  async function handleCorrection(reason: string, correctedItems: ReplacementItem[], confirmed: boolean) {
    if (!invoice || !correctionForm || !canSubmitCorrection || !confirmed || correctionPending || formQuery.isFetching) return;
    try {
      if (isReplacementForm) {
        await replacement.mutateAsync({ invoice, reason, items: correctedItems, confirmed });
      } else {
        await sameNumberCorrection.mutateAsync({ invoice, replacement: restoreFrom, reason, items: correctedItems, confirmed });
      }
      onOpenChange(false);
    } catch {
      // Keep the draft open so the user can review the server response.
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(next) => {
      if (!correctionPending) onOpenChange(next);
    }} className="max-w-3xl sm:max-h-[85dvh] sm:overflow-y-auto">
        <ResponsiveDialogHeader dir={isAr ? "rtl" : "ltr"}>
          <ResponsiveDialogTitle className="text-start">
            {correctionForm
              ? text("تصحيح البنود والأسعار", "Correct items and prices")
              : text("تعديل فاتورة", "Edit invoice")} <bdi>{invoice?.invoice_number}</bdi>
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="text-start">
            {isReplacementForm
              ? text(
                "يصدر التصحيح فاتورة بديلة برقم جديد مع حفظ الفاتورة الأصلية وسبب التصحيح في سجل التدقيق.",
                "The correction issues a replacement with a new number and keeps the original invoice and correction reason in the audit trail.",
              )
              : correctionForm
                ? text(
                  "يُحفظ التصحيح على رقم الفاتورة الأصلي وتُسجّل تفاصيل التعديل في سجل الفاتورة.",
                  "The invoice keeps its original number, and the changes are recorded in its amendment history.",
                )
                : text("راجع بيانات الفاتورة وسجل الإصدار.", "Review invoice details and the issuance record.")}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        {correctionForm && invoice ? (
          <InsuranceInvoiceReplacementForm invoice={invoice} mode={correctionForm.mode} restoreFrom={restoreFrom}
            approvedSubtotal={approvedSubtotal} isAr={isAr}
            pending={correctionPending} checking={!canSubmitCorrection || formQuery.isFetching}
            error={formProblem ? insuranceInvoiceCorrectionMessage(formProblem, !isAr)
              : formQuery.isError ? text("تعذّر التحقق من أهلية التصحيح.", "Correction eligibility could not be verified.") : null}
            onBack={() => setCorrectionForm(null)}
            onRefresh={() => void formQuery.refetch()} onSave={handleCorrection} />
        ) : <>
        <div className="space-y-4 p-1" dir={isAr ? "rtl" : "ltr"}>
          {/* Invoice Number + Issue Date + L.P.O + Due + Status */}
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <Label className="text-xs">{text("رقم الفاتورة", "Invoice number")}</Label>
              <Input
                aria-label={text("رقم الفاتورة", "Invoice number")}
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="INV-26-000073"
                dir="ltr"
                className="font-mono"
                readOnly={!canCorrectNumber}
              />
              {canCorrectHistoricalNumber && (
                <p className="mt-1 text-xs text-muted-foreground">{text(
                  "احفظ تصحيح الرقم التاريخي منفصلًا عن باقي الحقول مع إبقاء تسلسله.",
                  "Save the historical number correction separately and preserve its sequence.",
                )}</p>
              )}
              {!canCorrectHistoricalNumber && hasRole("admin") && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {canCorrectIssuedNumber
                    ? (isAr ? "اختر رقمًا سابقًا غير مستخدم من سنة الفاتورة؛ يُحفظ التصحيح وحده." : "Choose an unused earlier number in this invoice year; save the number separately.")
                    : (isAr ? "تصحيح الرقم الرسمي مغلق." : "Official number correction is closed.")}{" "}
                  <Link to="/settings/numbering" className="text-primary underline">
                    {isAr ? "إعدادات التصحيح" : "Correction settings"}
                  </Link>
                </p>
              )}
            </div>
            <div>
              <Label className="text-xs">{text("تاريخ إصدار الفاتورة الضريبية", "Invoice issue date")}</Label>
              <Input type="date" aria-label={text("تاريخ إصدار الفاتورة الضريبية", "Invoice issue date")}
                value={invoiceDate} onChange={(e) => { setOtherFieldsEdited(true); setInvoiceDate(e.target.value); }} />
            </div>
            <div>
              <Label className="text-xs">{text("رقم أمر الشراء (LPO)", "LPO number")}</Label>
              <Input value={allowLegacyBillingEdit ? lpo : invoice?.lpo_number || ""}
                readOnly={!allowLegacyBillingEdit}
                aria-label={text("رقم أمر الشراء (LPO)", "LPO number")}
                onChange={(e) => { setOtherFieldsEdited(true); setLpo(e.target.value); }}
                placeholder="LPO-2025-0001" dir="ltr" />
            </div>
            <div>
              <Label className="text-xs">{text("تاريخ الاستحقاق", "Due date")}</Label>
              <Input type="date" aria-label={text("تاريخ الاستحقاق", "Due date")}
                value={dueDate} onChange={(e) => { setOtherFieldsEdited(true); setDueDate(e.target.value); }} />
            </div>
            <div>
              <Label className="text-xs">{text("الحالة", "Status")}</Label>
              <Select value={status} onValueChange={(v) => { setOtherFieldsEdited(true); setStatus(v as InsuranceInvoice["status"]); }}>
                <SelectTrigger aria-label={text("الحالة", "Status")}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="issued">{text("صادرة", "Issued")}</SelectItem>
                  <SelectItem value="partial" disabled>{text("مدفوعة جزئيًا حسب الدفعات", "Partially paid from payments")}</SelectItem>
                  <SelectItem value="paid" disabled>{text("مدفوعة حسب الدفعات", "Paid from payments")}</SelectItem>
                  <SelectItem value="overdue">{text("متأخرة", "Overdue")}</SelectItem>
                  <SelectItem value="cancelled">{text("ملغاة", "Cancelled")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {invoiceNumberChanged && canCorrectNumber && (
            <div>
              <Label className="text-xs">{text("سبب تصحيح رقم الفاتورة", "Invoice number correction reason")}</Label>
              <Textarea value={numberChangeReason} onChange={(e) => setNumberChangeReason(e.target.value)}
                aria-label={text("سبب تصحيح رقم الفاتورة", "Invoice number correction reason")} rows={2} />
            </div>
          )}
          {invoiceDateChanged && canChangeIssuedDate && (
            <div>
              <Label className="text-xs">{text("سبب تغيير تاريخ الفاتورة", "Invoice date correction reason")}</Label>
              <Textarea
                value={dateChangeReason}
                onChange={(e) => { setOtherFieldsEdited(true); setDateChangeReason(e.target.value); }}
                aria-label={text("سبب تغيير تاريخ الفاتورة", "Invoice date correction reason")}
                rows={2}
              />
            </div>
          )}

          {/* Items */}
          <div className="border border-border rounded-lg overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-secondary/40 px-3 py-2">
              <span className="text-sm font-medium">{text("بنود الفاتورة", "Invoice items")}</span>
              {sameMode === "reverse" && candidateReplacement && (
                <Button type="button" size="sm" variant="outline" disabled={correctionBlockedByEdits || correctionPending}
                  onClick={() => openCorrection({ mode: "reverse", replacement: candidateReplacement })}>
                  {text("عكس الاستبدال وتصحيح البنود", "Reverse replacement and correct items")}
                </Button>
              )}
              {sameMode === "amend" && (
                <Button type="button" size="sm" variant="outline" disabled={correctionBlockedByEdits || correctionPending}
                  onClick={() => openCorrection({ mode: "amend" })}>
                  {text("تصحيح البنود بنفس الرقم", "Correct items on the same invoice")}
                </Button>
              )}
              {canReplace && (
                <Button type="button" size="sm" variant="outline" disabled={correctionBlockedByEdits || correctionPending}
                  onClick={() => openCorrection({ mode: "replacement" })}>
                  {text("تصحيح البنود والأسعار", "Correct items and prices")}
                </Button>
              )}
              {allowLegacyBillingEdit && (
                <Button size="sm" variant="outline" onClick={addRow} className="gap-1">
                  <Plus size={14} /> {text("إضافة بند", "Add item")}
                </Button>
              )}
            </div>
            {!allowLegacyBillingEdit && (
              <div className="space-y-2 p-3 text-sm">
                <p className="text-muted-foreground">
                  {sameMode || amendmentHistory.length ? text(
                    "استخدم إجراء التصحيح لحفظ البنود والأسعار تحت رقم الفاتورة نفسه.",
                    "Use the correction action to save items and prices under the same invoice number.",
                  ) : currentContext?.is_locked ? text(
                    "بيانات الإصدار محفوظة. استخدم إجراء التصحيح عند توفره.",
                    "Issued billing details are preserved. Use the correction action when available.",
                  ) : correctionContext.isError ? text(
                    "تعذّر التحقق من إمكانية تعديل البنود والأسعار.",
                    "Could not verify whether items and prices can be edited.",
                  ) : text("جارٍ التحقق من بيانات الإصدار…", "Checking issuance details…")}
                </p>
                {!sameMode && !canReplace && (sameNumberUnavailable || currentContext?.reason) && (
                  <p className="text-muted-foreground">
                    {insuranceInvoiceCorrectionMessage(sameNumberUnavailable || currentContext?.reason, !isAr)}
                  </p>
                )}
                {(sameMode || canReplace) && (otherFieldsEdited || invoiceNumberChanged) && (
                  <p className="text-muted-foreground">{text(
                    "احفظ التعديلات الحالية وأعد فتح الفاتورة قبل بدء التصحيح.",
                    "Save these edits and reopen the invoice before starting the correction.",
                  )}</p>
                )}
                <ul className="divide-y divide-border">
                  {recordedItems.map((item, index) => (
                    <li key={index} className="flex flex-wrap justify-between gap-1 py-2">
                      <span className="break-words">{item.description}</span>
                      <bdi>
                        {item.quantity} × {Number(item.unit_price).toFixed(3)} OMR
                      </bdi>
                    </li>
                  ))}
                </ul>
                {!recordedItems.length && (
                  <p className="text-muted-foreground">{text("لا توجد بنود محفوظة.", "No recorded line items.")}</p>
                )}
              </div>
            )}
            {allowLegacyBillingEdit && <div className="divide-y divide-border">
              {items.map((it, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 p-2 items-center">
                  <Input
                    className="col-span-6"
                    placeholder={text("وصف البند", "Item description")}
                    aria-label={text("وصف البند", "Item description")}
                    value={it.description}
                    onChange={(e) => updateRow(i, { description: e.target.value })}
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min={0}
                    step={1}
                    placeholder={text("الكمية", "Quantity")}
                    aria-label={text("الكمية", "Quantity")}
                    value={it.quantity}
                    onChange={(e) => updateRow(i, { quantity: Number(e.target.value) || 0 })}
                  />
                  <Input
                    className="col-span-3"
                    type="number"
                    min={0}
                    step={0.001}
                    placeholder={text("سعر الوحدة", "Unit price")}
                    aria-label={text("سعر الوحدة", "Unit price")}
                    value={it.unit_price}
                    onChange={(e) => updateRow(i, { unit_price: Number(e.target.value) || 0 })}
                    dir="ltr"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="col-span-1 h-8 w-8 text-destructive"
                    aria-label={`${text("حذف البند", "Remove item")} ${i + 1}`}
                    onClick={() => removeRow(i)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))}
              {items.length === 0 && (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {text("أضف بندًا للفاتورة.", "Add an invoice item.")}
                </div>
              )}
            </div>}
          </div>

          <InsuranceInvoiceAmendmentHistory amendments={amendmentHistory} isAr={isAr} />

          {/* Totals */}
          <div className="bg-secondary/30 rounded-lg p-3 space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{text("المجموع قبل الضريبة", "Subtotal")}</span>
              <span dir="ltr">{subtotal.toFixed(3)} OMR</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{text("ضريبة القيمة المضافة", "VAT")}</span>
              <span dir="ltr">{vat.toFixed(3)} OMR</span>
            </div>
            <div className="flex justify-between font-bold border-t border-border pt-1">
              <span>{text("الإجمالي", "Total")}</span>
              <span dir="ltr">{total.toFixed(3)} OMR</span>
            </div>
          </div>

          {/* Collection is read-only here; claim_payments is the SSOT. */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">{text("المبلغ المحصل", "Collected amount")}</Label>
              <Input
                value={Number(invoice?.paid_amount || 0).toFixed(3)}
                readOnly
                disabled
                dir="ltr"
              />
              <p className="mt-1 text-[11px] text-muted-foreground">
                {text("يُحدّث تلقائيًا من سندات الدفعات الفعلية.", "Updated automatically from recorded payments.")}
              </p>
            </div>
            <div className="md:col-span-2">
              <Label className="text-xs">{text("ملاحظات", "Notes")}</Label>
              <Textarea
                value={notes}
                onChange={(e) => { setOtherFieldsEdited(true); setNotes(e.target.value); }}
                aria-label={text("ملاحظات", "Notes")}
                placeholder={text("ملاحظات إضافية تظهر في الفاتورة", "Additional invoice notes")}
                rows={2}
              />
            </div>
          </div>
        </div>

        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{text("إلغاء", "Cancel")}</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? text("جارٍ الحفظ…", "Saving…") : invoiceNumberChanged
              ? text("تصحيح رقم الفاتورة", "Correct invoice number") : text("حفظ التعديلات", "Save changes")}
          </Button>
        </ResponsiveDialogFooter>
        </>}
    </ResponsiveDialog>
  );
}
