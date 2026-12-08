import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ResponsiveDialogFooter } from "@/components/ui/responsive-dialog";
import type { InsuranceInvoice, InsuranceInvoiceCorrectionReplacement } from "@/hooks/useInsuranceInvoices";
import { formatBaiza, parseReplacementItems, type ReplacementItemDraft, type ReplacementItem } from "@/lib/insuranceInvoiceCorrection";

type Props = {
  invoice: InsuranceInvoice;
  mode?: "replacement" | "reverse" | "amend";
  restoreFrom?: InsuranceInvoiceCorrectionReplacement | null;
  approvedSubtotal: bigint | null;
  pending: boolean;
  checking: boolean;
  error: string | null;
  isAr: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onSave: (reason: string, items: ReplacementItem[], confirmed: boolean) => void;
};

const emptyItem: ReplacementItemDraft = { description: "", quantity: "1", unit_price: "" };

export function InsuranceInvoiceReplacementForm({
  invoice, mode = "replacement", restoreFrom, approvedSubtotal, pending, checking, error, isAr, onBack, onRefresh, onSave,
}: Props) {
  const text = (ar: string, en: string) => isAr ? ar : en;
  const fieldId = useId();
  const initialItems = restoreFrom?.items?.length ? restoreFrom.items : invoice.items;
  const [items, setItems] = useState<ReplacementItemDraft[]>(() => Array.isArray(initialItems) && initialItems.length
    ? initialItems.map((item) => ({
      description: item?.description ?? "",
      quantity: String(item?.quantity ?? ""),
      unit_price: String(item?.unit_price ?? ""),
    }))
    : [emptyItem]);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const result = parseReplacementItems(items);
  const matchesApproval = approvedSubtotal !== null && result?.subtotal === approvedSubtotal;
  const ready = !!result && matchesApproval && reason.trim().length >= 4 && confirmed && !checking && !pending;

  function save(event: FormEvent) {
    event.preventDefault();
    if (ready && result) onSave(reason, result.items, confirmed);
  }

  function update(index: number, patch: Partial<ReplacementItemDraft>) {
    setItems((current) => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  const money = (value: bigint | null) => value === null ? "—" : `${formatBaiza(value)} OMR`;
  const submitLabel = pending
    ? mode === "replacement" ? text("جارٍ الإصدار…", "Issuing…") : text("جارٍ حفظ التصحيح…", "Saving correction…")
    : mode === "reverse" ? text("استعادة الأصل وحفظ التصحيح", "Restore original and save correction")
    : mode === "amend" ? text("حفظ التصحيح بنفس الرقم", "Save correction on the same invoice")
    : text("إصدار الفاتورة البديلة", "Issue replacement invoice");

  return (
    <form className="space-y-4" dir={isAr ? "rtl" : "ltr"} onSubmit={save}>
      <fieldset className="space-y-4" disabled={pending}>
        {mode === "reverse" && restoreFrom && (
          <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p>{text("الفاتورة الأصلية التي ستعود سارية", "Original invoice to restore")}: <bdi>{invoice.invoice_number}</bdi></p>
            <p>{text("الفاتورة البديلة التي ستُلغى", "Replacement invoice to cancel")}: <bdi>{restoreFrom.invoice_number}</bdi></p>
            {!!restoreFrom.items?.length && (
              <p>{text("البنود أدناه مأخوذة من الفاتورة البديلة. راجعها وعدّلها قبل الحفظ.", "The items below are from the replacement invoice. Review and edit them before saving.")}</p>
            )}
          </div>
        )}
        <div className="space-y-2">
          {items.map((item, index) => (
            <fieldset key={index} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 rounded-md border p-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)_minmax(0,1.5fr)_auto]">
              <legend className="px-1 text-xs text-muted-foreground">
                {text("البند", "Item")} {index + 1}
              </legend>
              <Label className="col-span-3 min-w-0 space-y-1 text-xs sm:col-span-1">
                <span>{text("الوصف", "Description")}</span>
                <Input required maxLength={500} value={item.description}
                  onChange={(event) => update(index, { description: event.target.value })} />
              </Label>
              <Label className="min-w-0 space-y-1 text-xs">
                <span>{text("الكمية", "Quantity")}</span>
                <Input type="number" required min="0.001" max="999999.999" step="0.001" dir="ltr"
                  value={item.quantity} onChange={(event) => update(index, { quantity: event.target.value })} />
              </Label>
              <Label className="min-w-0 space-y-1 text-xs">
                <span>{text("سعر الوحدة", "Unit price")}</span>
                <Input type="number" required min="0" max="999999999.999" step="0.001" dir="ltr"
                  value={item.unit_price} onChange={(event) => update(index, { unit_price: event.target.value })} />
              </Label>
              <Button type="button" variant="ghost" size="icon" className="text-destructive"
                aria-label={`${text("حذف البند", "Remove item")} ${index + 1}`}
                disabled={items.length === 1} onClick={() => setItems(items.filter((_, i) => i !== index))}>
                <Trash2 size={16} />
              </Button>
            </fieldset>
          ))}
          <Button type="button" size="sm" variant="outline" className="gap-1" disabled={items.length >= 100}
            onClick={() => setItems([...items, emptyItem])}>
            <Plus size={14} /> {text("إضافة بند", "Add item")}
          </Button>
        </div>

        <div className="space-y-2">
          <dl className="space-y-1 rounded-md bg-muted p-3 text-sm tabular-nums" aria-live="polite">
            <div className="flex justify-between gap-2">
              <dt>{text("المبلغ المعتمد قبل الضريبة", "Approved subtotal")}</dt>
              <dd dir="ltr">{money(approvedSubtotal)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{text("مجموع البنود قبل الضريبة", "Items subtotal")}</dt>
              <dd dir="ltr">{money(result?.subtotal ?? null)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{text("ضريبة القيمة المضافة", "VAT")}</dt>
              <dd dir="ltr">{money(result?.vat ?? null)}</dd>
            </div>
            <div className="flex justify-between gap-2 font-semibold">
              <dt>{mode === "replacement"
                ? text("إجمالي الفاتورة البديلة", "Replacement invoice total")
                : text("إجمالي الفاتورة بعد التصحيح", "Corrected invoice total")}</dt>
              <dd dir="ltr">{money(result?.total ?? null)}</dd>
            </div>
          </dl>
          {!result && (
            <p className="text-sm text-muted-foreground" role="status">{text(
              "أكمل وصف كل بند وكميته وسعر الوحدة بدقة ثلاث منازل عشرية.",
              "Enter a description, quantity and unit price for each item, up to three decimal places.",
            )}</p>
          )}
          {result && approvedSubtotal !== null && !matchesApproval && (
            <div className="space-y-1 text-sm text-destructive" role="status">
              <p>{text(
                "يجب أن يطابق مجموع البنود قبل الضريبة المبلغ المعتمد. إذا تغيّر المبلغ المعتمد، حدّثه أولًا من المطالبة وفق المستندات المعتمدة.",
                "The items subtotal must match the approved amount. If the approved amount changed, update it on the claim using the approved documents.",
              )}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Link className="text-primary underline" to={`/insurance/${invoice.claim_id}`} target="_blank" rel="noreferrer">
                  {text("فتح المطالبة", "Open claim")}
                </Link>
                <Button type="button" variant="outline" size="sm" disabled={checking} onClick={onRefresh}>
                  {text("تحديث المبلغ المعتمد", "Refresh approved amount")}
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-reason`}>{text("سبب التصحيح", "Correction reason")}</Label>
          <Textarea id={`${fieldId}-reason`} required minLength={4} maxLength={1000} value={reason}
            onChange={(event) => setReason(event.target.value)} rows={2} />
        </div>
        <Label className="flex items-start gap-2 text-sm leading-5">
          <input className="mt-1 shrink-0" type="checkbox" required checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)} />
          <span>{mode === "reverse"
            ? text(
              "أؤكد أن الفاتورتين لم تُرسلا لشركة التأمين ولم تُرحّلا محاسبيًا أو تُدرجا في إقرار ضريبي.",
              "I confirm neither invoice has been sent to the insurer, posted to the accounts, or included in a tax return.",
            )
            : text(
              "أؤكد أن هذه الفاتورة لم تُرسل لشركة التأمين ولم تُرحّل محاسبيًا أو تُدرج في إقرار ضريبي.",
              "I confirm this invoice has not been sent to the insurer, posted to the accounts, or included in a tax return.",
            )}</span>
        </Label>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      </fieldset>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onBack}>
          {text("رجوع", "Back")}
        </Button>
        <Button type="submit" disabled={!ready}>
          {submitLabel}
        </Button>
      </ResponsiveDialogFooter>
    </form>
  );
}
