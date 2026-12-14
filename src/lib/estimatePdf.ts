import { formatOMR } from "@/lib/money";
import { formatDateEnglish } from "@/lib/formatters/numberFormat";
import { formatPlate } from "@/lib/plateUtils";
import { renderRepairEstimate } from "@/lib/insurancePdfLayout";
import {
  ESTIMATE_CATEGORY_LABEL,
  ESTIMATE_STATUS_LABEL,
  ESTIMATE_TYPE_LABEL,
  type UnifiedEstimate,
} from "@/lib/unifiedEstimates";

/** The unified ledger supplies its own item VAT and closing amounts. */
export function buildEstimatePdfHtml(estimate: UnifiedEstimate, lang: "ar" | "en" = "ar") {
  const text = (ar: string, en: string) => lang === "ar" ? ar : en;
  const vatEnabled = Boolean(estimate.vat_enabled);
  const vehicle = estimate.vehicle;
  return renderRepairEstimate({
    number: estimate.estimate_number,
    title: ESTIMATE_TYPE_LABEL[estimate.estimate_type],
    date: estimate.estimate_date,
    company: estimate.claim?.insurance_company,
    claim: estimate.claim?.claim_number,
    vehicle: {
      make: vehicle?.brand || vehicle?.make,
      model: vehicle?.model,
      plate: formatPlate(vehicle),
      year: vehicle?.year,
      vin: vehicle?.vin || vehicle?.vin_number,
    },
    detailsHeading: text("بيانات العميل والتقدير", "Customer & Estimate"),
    fields: [
      [text("العميل", "Customer"), estimate.customer?.name || "—"],
      [text("الهاتف", "Phone"), estimate.customer?.phone],
      [text("كود العميل", "Customer code"), estimate.customer?.customer_code],
      [text("الصلاحية", "Valid until"), formatDateEnglish(estimate.valid_until, { timeZone: "UTC" })],
      [text("الحالة", "Status"), ESTIMATE_STATUS_LABEL[estimate.status]?.[lang] || estimate.status],
      [text("أمر العمل", "Work order"), estimate.work_order?.order_number],
    ],
    itemsHeading: text("بنود التقدير", "Estimate Items"),
    columns: ["#", text("الفئة", "Category"), text("الوصف", "Description"), text("الكمية", "Qty"),
      text("السعر", "Rate"), text("قبل الضريبة", "Subtotal"), text("الضريبة", "VAT"), text("الإجمالي", "Total")],
    descriptionColumn: 2,
    rows: (estimate.items || []).map((item, i) => [
      i + 1,
      ESTIMATE_CATEGORY_LABEL[item.category]?.[lang] || item.category,
      (lang === "ar" ? item.description_ar || item.description_en : item.description_en || item.description_ar) || "—",
      Number(item.quantity).toFixed(3),
      formatOMR(item.unit_price, ""),
      formatOMR(item.line_subtotal, ""),
      vatEnabled ? formatOMR(item.vat_amount, "") : "0.000",
      formatOMR(item.line_total, ""),
    ]),
    totals: [
      [text("المجموع قبل الضريبة", "Subtotal before VAT"), formatOMR(estimate.subtotal)],
      [vatEnabled ? `VAT ${Number(estimate.vat_rate).toFixed(2)}%` : text("لا تنطبق الضريبة", "VAT: Not Applied"), formatOMR(vatEnabled ? estimate.vat_amount : 0)],
      [text("الإجمالي", "Total"), formatOMR(estimate.total)],
    ],
    terms: estimate.terms,
    notes: estimate.notes,
    signers: [
      { title: text("توقيع العميل", "Customer signature") },
      { title: text("اعتماد الورشة", "Workshop approval") },
    ],
  }, lang);
}
