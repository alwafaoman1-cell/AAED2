import { insuranceInvoiceError } from "@/lib/insuranceInvoiceEligibility";

export type ReplacementItem = {
  description: string;
  quantity: number;
  unit_price: number;
};

export type ReplacementItemDraft = {
  description: string;
  quantity: string;
  unit_price: string;
};

export function toBaiza(value: string | number): bigint | null {
  const match = String(value).trim().match(/^(\d{0,9})(?:\.(\d{0,3}))?$/);
  if (!match || !(match[1] || match[2])) return null;
  return BigInt(match[1] || 0) * 1000n + BigInt((match[2] || "").padEnd(3, "0"));
}

export function formatBaiza(value: bigint): string {
  return `${value / 1000n}.${String(value % 1000n).padStart(3, "0")}`;
}

export function parseReplacementItems(rows: ReplacementItemDraft[]) {
  if (!rows.length || rows.length > 100) return null;
  const items: ReplacementItem[] = [];
  let subtotal = 0n;
  for (const row of rows) {
    const description = row.description.trim();
    const quantity = toBaiza(row.quantity);
    const price = toBaiza(row.unit_price);
    if (!description || description.length > 500 || quantity === null || quantity <= 0n
      || quantity > 999999999n || price === null || price > 999999999999n) return null;

    subtotal += (quantity * price + 500n) / 1000n;
    items.push({ description, quantity: Number(quantity) / 1000, unit_price: Number(price) / 1000 });
  }
  const vat = (subtotal * 5n + 50n) / 100n;
  return { items, subtotal, vat, total: subtotal + vat };
}

const correctionErrors: Record<string, readonly [string, string]> = {
  FORBIDDEN: ["صلاحية تصحيح فاتورة التأمين مطلوبة.", "Insurance invoice correction permission is required."],
  NOT_FOUND: ["تعذّر العثور على الفاتورة في شركتك.", "The invoice was not found in your company."],
  STALE: ["تغيّرت بيانات الفاتورة. أعد فتحها ثم راجع التصحيح.", "The invoice changed. Reopen it and review the correction."],
  GROUPED: ["تحتاج الفاتورة المجمّعة إلى مراجعة محاسبية.", "Grouped invoices require accounting review."],
  ALREADY_REPLACED: ["صدر بديل لهذه الفاتورة. حدّث قائمة الفواتير.", "A replacement exists for this invoice. Refresh the invoice list."],
  ARCHIVED: ["توجد نسخة نهائية محفوظة لإحدى الفاتورتين. راجع المحاسب لتصحيحها.", "One of the invoices has a finalized copy. Ask accounting to review the correction."],
  ACTIVE_CONFLICT: ["توجد فاتورة سارية أخرى للمطالبة. راجع قائمة الفواتير.", "The claim has another active invoice. Review its invoice list."],
  NOT_ELIGIBLE: ["هذه الفاتورة غير مؤهلة للتصحيح بنفس الرقم.", "This invoice is not eligible for correction under the same number."],
  NO_CHANGE: ["عدّل بندًا أو سعرًا قبل حفظ التصحيح.", "Change an item or price before saving the correction."],
  LPO_CHANGED: ["تغيّر أمر الشراء المثبت. راجع المطالبة وأعد فتح الفاتورة.", "The recorded LPO changed. Review the claim and reopen the invoice."],
  STATUS: ["حالة الفاتورة تتطلب مراجعة محاسبية قبل التصحيح.", "The invoice status requires accounting review before correction."],
  SETTLEMENT: ["للفاتورة حركة دفع أو تسوية. راجع المحاسب لتصحيحها.", "The invoice has a payment or settlement. Ask accounting to review the correction."],
  POSTED: ["الفاتورة مرتبطة بقيد محاسبي أو إقرار. راجع المحاسب لتصحيحها.", "The invoice is linked to an accounting entry or a return. Ask accounting to review the correction."],
  SHARED: ["الفاتورة أُرسلت أو لها رابط مشاركة. راجع المحاسب لتصحيحها.", "The invoice was sent or has a share link. Ask accounting to review the correction."],
  ATTESTATION_REQUIRED: ["أكّد حالة الإرسال والترحيل والإقرار قبل حفظ التصحيح.", "Confirm the sending, posting and filing status before saving the correction."],
  ITEMS_INVALID: ["راجع أوصاف البنود والكميات وأسعار الوحدة.", "Review the descriptions, quantities and unit prices."],
  REASON_REQUIRED: ["أدخل سبب التصحيح لسجل التدقيق.", "Enter the correction reason for the audit trail."],
  NOT_CONFIRMED: ["تعذّر التحقق من إتمام التصحيح. راجع قائمة الفواتير قبل إعادة المحاولة.", "The correction could not be confirmed. Check the invoice list before retrying."],
};

export function insuranceInvoiceCorrectionMessage(error: unknown, isEnglish: boolean): string {
  const code = typeof error === "string" ? error : (error as { message?: string } | null)?.message ?? "";
  if (code.includes("INSURANCE_INVOICE_SAME_NUMBER_NOT_CONFIRMED")) {
    return isEnglish
      ? "The saved correction could not be verified. Refresh the invoice list and check its amendment history before retrying."
      : "تعذّر التحقق من حفظ التصحيح. حدّث قائمة الفواتير وراجع سجل التعديلات قبل إعادة المحاولة.";
  }
  const match = /INSURANCE_INVOICE_CORRECTION_([A-Z_]+)/.exec(code);
  const translated = match && correctionErrors[match[1]];
  if (translated) return translated[isEnglish ? 1 : 0];
  if (code.includes("INSURANCE_INVOICE_AMOUNT_MISMATCH")) {
    return isEnglish
      ? "The subtotal must match the latest approved claim or documented LPO amount."
      : "يجب أن يطابق المجموع قبل الضريبة مبلغ المطالبة المعتمد أو مبلغ أمر الشراء الموثّق.";
  }
  const issueError = insuranceInvoiceError(code, isEnglish);
  if (code.startsWith("INSURANCE_INVOICE_") && issueError !== code) return issueError;
  return isEnglish ? "Could not complete the invoice correction." : "تعذّر إكمال تصحيح الفاتورة.";
}
