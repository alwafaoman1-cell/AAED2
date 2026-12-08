// PDF Generator for Alwafa ERP - Bilingual (Arabic/English) Professional Documents
// Returns HTML strings for inline preview + supports open-in-window
import { toEnglishDigits } from "./numberUtils";
import { renderWithCustomTemplate } from "./printTemplates/resolver";
import type { DocType } from "./printTemplates/schema";
import QRCode from "qrcode";
import { openSanitizedPdfWindow } from "./safePdfWindow";
import { buildPublicUrl } from "./publicAccessSettingsStore";
import { getTemplateSettings, STAMP_SIZE_PX, type PdfTemplateSettings } from "./pdfTemplateSettings";
import { escapeHtml, safePdfImageSrc } from "./safeHtml";
import { pdfControlledLabel } from "./pdfDisplayLabels";
// Compatibility API: all callers share the lightweight module's one cache.
export * from "./pdfTemplateSettings";

export type PdfDocumentLanguage = "ar" | "en";
/** Localize generated labels only; never translate stored names, notes or items. */
export const pdfLanguageLabel = (legacy: string, english: string, language?: PdfDocumentLanguage) =>
  language === "en" ? english : legacy;
export const pdfLanguageStyles = (language?: PdfDocumentLanguage) => language === "en" ? `
  html[lang="en"] body{direction:ltr;text-align:left}
  html[lang="en"] .section-title{border-right:0;border-left:3px solid currentColor;padding-right:0;padding-left:9px}
  html[lang="en"] thead th{text-align:left}
  html[lang="en"] .signature-area .sig,html[lang="en"] .brand-center,html[lang="en"] .claim-right,
  html[lang="en"] .bill-cell.bill-to,html[lang="en"] .items .desc{direction:ltr}
` : "";

/** رابط تتبع عام آمن. المفتاح يجب أن يكون tracking_token وليس رقم الأمر أو UUID الداخلي. */
export function getTrackingUrl(trackingToken?: string): string {
  if (!trackingToken) return "";
  return buildPublicUrl(`/p/${encodeURIComponent(trackingToken)}`);
}

/** يبني QR كـ dataURL متزامناً (cache بسيط لتفادي إعادة التوليد) */
const _qrCache: Record<string, string> = {};
export async function buildTrackingQrDataUrl(trackingToken?: string): Promise<string> {
  const url = getTrackingUrl(trackingToken);
  if (!url) return "";
  if (_qrCache[url]) return _qrCache[url];
  try {
    const dataUrl = await QRCode.toDataURL(url, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#0f172a", light: "#ffffff" },
    });
    _qrCache[url] = dataUrl;
    return dataUrl;
  } catch {
    return "";
  }
}

/** نسخة sync تستخدم الـ cache فقط — للقوالب التي لا تستطيع await */
export function getTrackingQrFromCache(trackingToken?: string): string {
  const url = getTrackingUrl(trackingToken);
  return url ? (_qrCache[url] || "") : "";
}

/** Try custom template first; if no active template found, returns null and caller uses legacy generator. */
function tryCustomTemplate(docType: DocType, data: any, title?: string): string | null {
  try {
    return renderWithCustomTemplate(docType, data, title);
  } catch (e) {
    console.warn("[pdfGenerator] custom template render failed, fallback to legacy:", e);
    return null;
  }
}

interface InvoiceData {
  invoiceNumber: string;
  date: string;
  customerName: string;
  customerPhone?: string;
  vehicleInfo: string;
  plateNumber: string;
  items: { description: string; quantity: number; unitPrice: number; total: number }[];
  subtotal: number;
  vat: number;
  total: number;
  notes?: string;
  /** شروط الدفع المختارة (تظهر تحت بطاقة العميل/المركبة) */
  paymentTerms?: string;
  /** عبارة "تم الدفع عبر …" تظهر في أسفل الفاتورة عند تسجيل الدفعات */
  paidVia?: string;
  /** المبلغ المدفوع والمتبقي لعرضهم في صندوق الإجماليات */
  paidTotal?: number;
  balanceDue?: number;
  /** مرجع الفاتورة أو رقم أمر الشراء/العقد. */
  reference?: string;
}

interface WorkOrderData {
  orderNumber: string;
  workOrderType?: "general_customer" | "insurance";
  trackingToken?: string;
  date: string;
  customerName: string;
  customerPhone: string;
  vehicleType: string;
  model: string;
  year: string;
  plateNumber: string;
  vin: string;
  insurance: string;
  claimNumber: string;
  serviceType: string;
  technician: string;
  status: string;
  totalCost: number;
  description?: string;
  color?: string;
  mileage?: string;
  laborCost?: number;
  partsCost?: number;
  extraExpenses?: { label: string; amount: number; notes?: string }[];
  depositApplied?: number;
  photos?: { phase: string; dataUrl: string; caption?: string }[];
  customerSignatureDataUrl?: string;
  customerSignatureName?: string;
  customerSignatureDate?: string;
  workItems?: { title: string; note?: string }[];
  partsNeeded?: { name: string; quantity?: number; notes?: string; status?: string }[];
}

interface InspectionData {
  inspectionId: string;
  workOrderId: string;
  date: string;
  customerName: string;
  vehicleInfo: string;
  damageType: string;
  photoCount: number;
  status: string;
  notes?: string;
}


// Bilingual label helper
const bi = (ar: string, en: string, language?: PdfDocumentLanguage) =>
  language === "en" ? `<span class="bi">${en}</span>` : `<span class="bi"><span class="ar">${ar}</span><span class="en">${en}</span></span>`;

function getBaseStyles(s: PdfTemplateSettings) {
  s = { ...s, primaryColor: safePdfColor(s.primaryColor) };
  return `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@300;400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;direction:rtl;color:#1a1a2e;background:#f8f9fa;padding:0}
    .page{width:210mm;min-height:297mm;margin:8mm auto;background:white;padding:12mm 12mm 15mm;box-shadow:0 2px 20px rgba(0,0,0,0.1);position:relative;overflow:visible}
    .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid ${safePdfColor(s.primaryColor)};padding-bottom:10px;margin-bottom:14px;break-inside:avoid;page-break-inside:avoid}
    .company-info h1{font-size:17px;font-weight:700;color:#1a1a2e;margin-bottom:2px}
    .company-info .en-name{font-size:11.5px;color:#444;font-weight:600;margin-bottom:4px;font-family:'Inter',sans-serif;letter-spacing:0.3px}
    .company-info .details{font-size:8.8px;color:#888;line-height:1.55}
    .company-info .details .en-line{font-family:'Inter',sans-serif;direction:ltr;text-align:right;display:block}
    .doc-badge{background:linear-gradient(135deg,${safePdfColor(s.primaryColor)},${adjustColor(s.primaryColor,-15)});color:white;padding:8px 16px;border-radius:7px;text-align:center;min-width:145px}
    .doc-badge .label-ar{font-size:11px;opacity:0.95;font-weight:600}
    .doc-badge .label-en{font-size:9px;opacity:0.85;font-family:'Inter',sans-serif;letter-spacing:0.5px;text-transform:uppercase}
    .doc-badge .number{font-size:17px;font-weight:700;direction:ltr;font-family:'Inter',sans-serif;margin:3px 0}
    .doc-badge .date{font-size:9.5px;opacity:0.85;font-family:'Inter',sans-serif;direction:ltr}

    .section-title{font-size:12.5px;font-weight:600;color:${safePdfColor(s.primaryColor)};border-right:3px solid ${safePdfColor(s.primaryColor)};padding-right:9px;margin:14px 0 8px 0;display:flex;align-items:baseline;gap:10px;break-after:avoid;page-break-after:avoid}
    .section-title .en{font-size:10px;color:#888;font-weight:500;font-family:'Inter',sans-serif;text-transform:uppercase;letter-spacing:0.8px}

    .info-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px 22px;margin-bottom:12px}
    .info-row{display:flex;gap:8px;font-size:11.5px;padding:3px 0;align-items:baseline}
    .info-row .label{color:#888;min-width:130px;font-weight:500;font-size:11px}
    .info-row .label .en{font-size:9px;color:#aaa;font-family:'Inter',sans-serif;display:block;line-height:1}
    .info-row .value{color:#1a1a2e;font-weight:600;flex:1}

    .bi{display:inline-flex;flex-direction:column;line-height:1.15}
    .bi .ar{font-size:inherit}
    .bi .en{font-size:0.78em;color:#999;font-family:'Inter',sans-serif;font-weight:500;letter-spacing:0.3px}

    table{width:100%;border-collapse:collapse;margin:9px 0;font-size:11px;page-break-inside:auto}
    thead{display:table-header-group}
    tfoot{display:table-footer-group}
    tr,td,th{page-break-inside:avoid;break-inside:avoid}
    thead th{background:#1a1a2e;color:white;padding:7px 8px;text-align:right;font-weight:600;font-size:10px;vertical-align:top}
    thead th .en{display:block;font-size:8.5px;color:#bbb;font-family:'Inter',sans-serif;font-weight:500;text-transform:uppercase;letter-spacing:0.5px;margin-top:1px}
    thead th:first-child{border-radius:0 6px 6px 0}
    thead th:last-child{border-radius:6px 0 0 6px}
    tbody td{padding:7px 8px;border-bottom:1px solid #eee}
    tbody tr:hover{background:#fafafa}

    .totals-box{margin-top:12px;margin-right:auto;width:280px;border:2px solid #eee;border-radius:8px;overflow:visible;break-inside:avoid;page-break-inside:avoid}
    .totals-row{display:flex;justify-content:space-between;align-items:center;padding:7px 14px;font-size:11.5px;gap:10px}
    .totals-row:not(:last-child){border-bottom:1px solid #eee}
    .totals-row .amount{font-family:'Inter',sans-serif;font-weight:600;direction:ltr}
    .totals-row.total{background:linear-gradient(135deg,${safePdfColor(s.primaryColor)},${adjustColor(s.primaryColor,-15)});color:white;font-weight:700;font-size:13.5px;line-height:1.3;min-height:48px;padding-top:10px;padding-bottom:12px}

    .notes-box{margin-top:12px;padding:9px 12px;background:#f8f9fa;border-radius:8px;border-right:3px solid ${safePdfColor(s.primaryColor)};font-size:10.3px;color:#555;line-height:1.55;break-inside:avoid;page-break-inside:avoid}
    .notes-box .label-en{display:block;font-size:9px;color:#999;font-family:'Inter',sans-serif;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:3px}

    .footer,.pdf-flow-footer{position:static!important;margin-top:3mm;text-align:center;font-size:7.2px;color:#8a94a6;border-top:1px solid #e5e7eb;padding-top:1.4mm;line-height:1.3;break-inside:avoid;page-break-inside:avoid;clear:both}
    .footer .en{display:block;font-family:'Inter',sans-serif;color:#bbb}
    .pdf-signature-stamp{margin-top:4mm;display:grid;grid-template-columns:1fr 1.15fr;gap:7mm;align-items:end;break-inside:avoid;page-break-inside:avoid;clear:both;min-height:18mm}
    .pdf-signature-stamp .pdf-signature-box,.pdf-signature-stamp .pdf-stamp-box{min-height:17mm;text-align:center}
    .pdf-signature-stamp .pdf-stamp-box{border:1px dashed #cbd5e1;border-radius:4px;padding:1.2mm;color:#64748b;font-weight:700;display:flex;align-items:center;justify-content:center;background:#fff}
    .pdf-signature-stamp .pdf-signature-line{height:12mm;display:flex;align-items:flex-end;justify-content:center}
    .pdf-signature-stamp .pdf-signature-line:after{content:"";display:block;width:42mm;border-bottom:1px solid #10213c}
    .pdf-signature-stamp img{max-height:16mm;max-width:56mm;object-fit:contain}
    .pdf-signature-title,.pdf-stamp-title{font-size:10.5px;font-weight:800;color:#263b57;margin-bottom:2mm}

    .status-badge{display:inline-flex;flex-direction:column;align-items:center;padding:4px 12px;border-radius:14px;font-size:10.5px;font-weight:600;line-height:1.2}
    .status-badge .en{font-size:8.5px;font-weight:500;font-family:'Inter',sans-serif;opacity:0.85}
    .status-completed{background:#d4edda;color:#155724}
    .status-progress{background:#fff3cd;color:#856404}
    .status-pending{background:#cce5ff;color:#004085}

    .watermark{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-size:70px;font-weight:700;color:rgba(212,165,55,0.05);pointer-events:none;white-space:nowrap;font-family:'Inter',sans-serif}

    .currency{font-family:'Inter',sans-serif;direction:ltr;display:inline-block}

    @media print{body{background:white;padding:0}.page{margin:0;box-shadow:none;width:210mm;min-height:297mm;overflow:visible;break-after:page;page-break-after:always}.page:last-child{break-after:auto;page-break-after:auto}}
  `;
}

function adjustColor(hex: string, amount: number): string {
  const num = parseInt(hex.replace('#', ''), 16);
  const r = Math.min(255, Math.max(0, (num >> 16) + amount));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0x00FF) + amount));
  const b = Math.min(255, Math.max(0, (num & 0x0000FF) + amount));
  return `#${(r << 16 | g << 8 | b).toString(16).padStart(6, '0')}`;
}

// This setting is interpolated in CSS, not in an HTML text context.
function safePdfColor(value: string): string {
  return /^#[\da-f]{6}$/i.test(value) ? value : "#d4a537";
}

function wrapHtml(title: string, styles: string, body: string, language?: PdfDocumentLanguage): string {
  // ضمان عدم ظهور أرقام عربية هندية في أي مكان من المستند بعد التوليد
  const enforced = toEnglishDigits(body);
  return `<!DOCTYPE html><html lang="${language === "en" ? "en" : "ar"}" dir="${language === "en" ? "ltr" : "rtl"}"><head><meta charset="UTF-8"/><title>${escapeHtml(toEnglishDigits(title))}</title><style>${styles}${pdfLanguageStyles(language)}</style></head><body>${enforced}</body></html>`;
}

// Currency formatter — English digits, OMR-style with configurable decimals + symbol
const omr = (n: number) => {
  const s = getTemplateSettings();
  const d = Math.max(0, Math.min(6, s.decimals ?? 3));
  const v = (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  return `<span class="currency">${toEnglishDigits(v)} ${escapeHtml(s.currencyCode || "OMR")}</span>`;
};

/** Centralized money formatter for UI — respects currency + decimals from settings */
export function formatMoney(n: number, opts?: { withSymbol?: boolean }): string {
  const s = getTemplateSettings();
  const d = Math.max(0, Math.min(6, s.decimals ?? 3));
  const v = (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  return opts?.withSymbol === false ? v : `${v} ${s.currencySymbol || "ر.ع"}`;
}

function headerHtml(s: PdfTemplateSettings, docLabelAr: string, docLabelEn: string, docNumber: string, docDate: string, badgeStyle = "", language?: PdfDocumentLanguage) {
  const logoBlock = s.logoUrl
    ? `<img src="${safePdfImageSrc(s.logoUrl)}" alt="logo" style="max-height:62px;max-width:140px;object-fit:contain;margin-bottom:8px;display:block;" />`
    : '';
  return `
    <div class="header">
      <div class="company-info">
        ${logoBlock}
        <h1>${escapeHtml(language === "en" ? s.companyNameEn : s.companyName)}</h1>
        ${language === "en" ? "" : `<div class="en-name">${escapeHtml(s.companyNameEn)}</div>`}
        <div class="details">
          ${pdfLanguageLabel("السجل التجاري / CR:", "CR:", language)} ${escapeHtml(s.commercialReg)}<br/>
          ${pdfLanguageLabel("الرقم الضريبي / VAT:", "VAT:", language)} ${escapeHtml(s.vatNumber)}<br/>
          ${escapeHtml(s.phone)} • ${escapeHtml(s.email)}<br/>
          ${language === "en" ? escapeHtml(s.addressEn || "") : `${escapeHtml(s.address)}${s.addressEn ? `<span class="en-line">${escapeHtml(s.addressEn)}</span>` : ''}`}
        </div>
      </div>
      <div class="doc-badge" ${badgeStyle ? `style="${badgeStyle}"` : ''}>
        ${language === "en" ? "" : `<div class="label-ar">${escapeHtml(docLabelAr)}</div>`}
        <div class="label-en">${escapeHtml(docLabelEn)}</div>
        <div class="number">${escapeHtml(docNumber)}</div>
        <div class="date">${escapeHtml(docDate)}</div>
      </div>
    </div>`;
}

function footerHtml(s: PdfTemplateSettings, language?: PdfDocumentLanguage) {
  if (language === "en") return `<div class="footer">${escapeHtml(s.companyNameEn)} • All Rights Reserved © ${new Date().getFullYear()}</div>`;
  if (s.footerText) {
    return `<div class="footer">${escapeHtml(s.footerText)}</div>`;
  }
  return `<div class="footer">
    ${escapeHtml(s.companyName)} • جميع الحقوق محفوظة © ${new Date().getFullYear()}
    <span class="en">${escapeHtml(s.companyNameEn)} • All Rights Reserved © ${new Date().getFullYear()}</span>
  </div>`;
}

export function pdfSignatureStampSectionHtml(options: {
  signatureUrl?: string;
  stampUrl?: string;
  responsibleName?: string;
  companyName?: string;
  companyNameEn?: string;
  commercialReg?: string;
  signatureTitle?: string;
  stampTitle?: string;
}): string {
  const signatureTitle = escapeHtml(options.signatureTitle || "التوقيع / SIGNATURE");
  const stampTitle = escapeHtml(options.stampTitle || "ختم الشركة / COMPANY STAMP");
  const signature = options.signatureUrl
    ? `<img src="${safePdfImageSrc(options.signatureUrl)}" alt="signature" />`
    : `<div class="pdf-signature-line"></div>`;
  const responsible = options.responsibleName
    ? `<div style="font-size:10px;color:#555;font-weight:600;margin-top:2mm;text-align:center;">${escapeHtml(options.responsibleName)}</div>`
    : "";
  const stamp = options.stampUrl
    ? `<img src="${safePdfImageSrc(options.stampUrl)}" alt="Company Stamp" />`
    : "";
  return `<section class="pdf-signature-stamp pdf-keep no-break">
    <div class="pdf-signature-box">
      <div class="pdf-signature-title">${signatureTitle}</div>
      ${signature}
      ${responsible}
    </div>
    <div>
      <div class="pdf-stamp-title">${stampTitle}</div>
      <div class="pdf-stamp-box">${stamp}</div>
    </div>
  </section>`;
}

/**
 * Renders the stamp + signature block based on template settings.
 * @param docType - which document type (toggles read from settings)
 */
export function stampSignatureHtml(
  s: PdfTemplateSettings,
  docType: "invoice" | "quote" | "voucher" | "report" | "workOrder" | "inspection",
  language?: PdfDocumentLanguage
): string {
  if (!s.stampEnabled) return "";
  const enabledMap: Record<typeof docType, boolean> = {
    invoice: s.stampOnInvoice,
    quote: s.stampOnQuote,
    voucher: s.stampOnVoucher,
    report: s.stampOnReport,
    workOrder: s.stampOnWorkOrder,
    inspection: s.stampOnInspection,
  };
  if (!enabledMap[docType]) return "";
  const requestedStampPosition = s.stampPosition;
  if (requestedStampPosition !== "watermark-center") {
    return pdfSignatureStampSectionHtml({
      signatureUrl: s.signatureUrl,
      stampUrl: s.stampUrl,
      responsibleName: s.responsibleName,
      companyName: s.companyName,
      companyNameEn: s.companyNameEn,
      commercialReg: s.commercialReg,
      signatureTitle: language === "en" ? "SIGNATURE" : undefined,
      stampTitle: language === "en" ? "COMPANY STAMP" : undefined,
    });
  }
  if (!s.stampUrl && !s.signatureUrl) return "";

  const size = STAMP_SIZE_PX[s.stampSize] || 150;
  const stampImg = s.stampUrl
    ? `<img src="${safePdfImageSrc(s.stampUrl)}" alt="${language === "en" ? "Company stamp" : "ختم"}" style="max-width:${size}px;max-height:${size}px;object-fit:contain;display:block;" />`
    : "";
  const sigImg = s.signatureUrl
    ? `<img src="${safePdfImageSrc(s.signatureUrl)}" alt="${language === "en" ? "Signature" : "توقيع"}" style="max-width:${size}px;max-height:${Math.round(size * 0.55)}px;object-fit:contain;display:block;" />`
    : "";
  const respName = s.responsibleName
    ? `<div style="font-size:10px;color:#555;font-weight:600;margin-top:4px;text-align:center;">${escapeHtml(s.responsibleName)}</div>`
    : "";

  // Watermark behind content
  if (s.stampPosition === "watermark-center" && s.stampUrl) {
    return `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-12deg);opacity:0.12;pointer-events:none;z-index:0;">
      <img src="${safePdfImageSrc(s.stampUrl)}" alt="${language === "en" ? "Company stamp" : "ختم"}" style="max-width:${size * 1.6}px;max-height:${size * 1.6}px;object-fit:contain;" />
    </div>`;
  }

  // Block: stamp on top of signature, with name below
  const block = `
    <div style="display:inline-flex;flex-direction:column;align-items:center;gap:6px;">
      ${stampImg}
      ${sigImg}
      ${respName}
    </div>`;

  let containerStyle = "margin-top:30px;display:flex;page-break-inside:avoid;";
  if (s.stampPosition === "bottom-right") containerStyle += "justify-content:flex-end;";
  else if (s.stampPosition === "bottom-left") containerStyle += "justify-content:flex-start;";
  else containerStyle += "justify-content:center;"; // bottom-center

  return `<div style="${containerStyle}">${block}</div>`;
}

// Bilingual label cell
const lbl = (ar: string, en: string, language?: PdfDocumentLanguage) =>
  language === "en" ? `<span class="label">${en}</span>` : `<span class="label">${ar}<span class="en">${en}</span></span>`;

const sectionTitle = (ar: string, en: string, language?: PdfDocumentLanguage) =>
  language === "en" ? `<div class="section-title">${en}</div>` : `<div class="section-title">${ar}<span class="en">${en}</span></div>`;

const th = (ar: string, en: string, extraStyle = "", language?: PdfDocumentLanguage) =>
  `<th${extraStyle ? ` style="${extraStyle}"` : ''}>${language === "en" ? en : `${ar}<span class="en">${en}</span>`}</th>`;

// ===== INVOICE =====
export function getInvoiceHtml(data: InvoiceData): string {
  const custom = tryCustomTemplate("tax_invoice", { ...data, ...getTemplateSettings(), date: data.date }, `Invoice ${data.invoiceNumber}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const itemsHtml = data.items.map((item, i) => `
    <tr>
      <td style="text-align:center;color:#888;">${i + 1}</td>
      <td>${escapeHtml(item.description)}</td>
      <td style="text-align:center;">${escapeHtml(item.quantity)}</td>
      <td style="text-align:center;">${omr(item.unitPrice)}</td>
      <td style="text-align:center;font-weight:600;">${omr(item.total)}</td>
    </tr>`).join('');

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'فاتورة ضريبية', 'TAX INVOICE', data.invoiceNumber, data.date)}

    <div style="margin:8px 0 12px;display:flex;gap:10px;">
      <div style="flex:1;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;background:#f9fafb;">
        <div style="font-size:9px;color:#6b7280;font-weight:700;letter-spacing:0.4px;margin-bottom:4px;">العميل · CUSTOMER</div>
        <div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:2px;">${escapeHtml(data.customerName || '—')}</div>
        <div style="font-size:9.5px;color:#4b5563;direction:ltr;text-align:right;font-family:'Inter',sans-serif;">${escapeHtml(data.customerPhone || '')}</div>
      </div>
      <div style="flex:1.2;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;background:#f9fafb;">
        <div style="font-size:9px;color:#6b7280;font-weight:700;letter-spacing:0.4px;margin-bottom:4px;">المركبة · VEHICLE</div>
        <div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:2px;">${escapeHtml(data.vehicleInfo || '—')}</div>
        <div style="font-size:9.5px;color:#4b5563;">رقم اللوحة: <span style="font-family:monospace;font-weight:700;color:#111827;">${escapeHtml(data.plateNumber || '—')}</span></div>
      </div>
    </div>

    ${data.paymentTerms ? `
    <div style="margin:0 0 10px;padding:6px 10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;font-size:10px;color:#1e3a8a;">
      <strong>شروط الدفع · Payment Terms:</strong> ${escapeHtml(data.paymentTerms)}
    </div>` : ''}

    ${data.reference ? `
    <div style="margin:0 0 10px;padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;font-size:10px;color:#374151;direction:ltr;text-align:left;">
      <strong>Reference:</strong> ${invoiceRefEscape(data.reference)}
    </div>` : ''}

    ${sectionTitle('تفاصيل الفاتورة', 'Invoice Details')}
    <table><thead><tr>
      ${th('#', 'No.', 'width:40px;text-align:center;')}
      ${th('الوصف', 'Description')}
      ${th('الكمية', 'Qty', 'width:60px;text-align:center;')}
      ${th('السعر', 'Unit Price', 'width:130px;text-align:center;')}
      ${th('المجموع', 'Total', 'width:140px;text-align:center;')}
    </tr></thead><tbody>${itemsHtml}</tbody></table>

    <div class="totals-box">
      <div class="totals-row"><span>${bi('المجموع الفرعي', 'Subtotal')}</span><span class="amount">${omr(data.subtotal)}</span></div>
      <div class="totals-row"><span>${bi(`ضريبة القيمة المضافة (${escapeHtml(s.vatRate)}%)`, `VAT (${escapeHtml(s.vatRate)}%)`)}</span><span class="amount">${omr(data.vat)}</span></div>
      <div class="totals-row total"><span>${bi('الإجمالي', 'Grand Total')}</span><span class="amount">${omr(data.total)}</span></div>
      ${(data.paidTotal || 0) > 0 ? `
      <div class="totals-row" style="color:#059669;"><span>${bi('المدفوع', 'Paid')}</span><span class="amount">${omr(data.paidTotal!)}</span></div>
      <div class="totals-row" style="color:#dc2626;font-weight:700;"><span>${bi('المتبقي', 'Balance Due')}</span><span class="amount">${omr(data.balanceDue ?? Math.max(0, data.total - (data.paidTotal || 0)))}</span></div>
      ` : ''}
    </div>

    ${data.paidVia ? `
    <div style="margin-top:14px;padding:10px 14px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:6px;font-size:11px;color:#065f46;text-align:center;font-weight:700;">
      ✓ تم الدفع عبر: ${escapeHtml(data.paidVia)} &nbsp;·&nbsp; Paid via: ${escapeHtml(data.paidVia)}
    </div>` : ''}

    ${data.notes ? `<div class="notes-box"><span class="label-en">Notes</span><strong>ملاحظات:</strong> ${escapeHtml(data.notes)}</div>` : ''}

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">توقيع العميل<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Customer Signature</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المحاسب المسؤول<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Accountant</span></div></div>
    </div>

    ${stampSignatureHtml(s, "invoice")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Invoice ${data.invoiceNumber}`, getBaseStyles(s), body);
}

export function generateInvoicePdf(data: InvoiceData) {
  const html = getInvoiceHtml(data);
  openSanitizedPdfWindow(html);
}

// ===== WORK ORDER =====
const escapeWorkOrderText = escapeHtml;

function workOrderHeaderHtml(s: PdfTemplateSettings, data: WorkOrderData, isInsurance: boolean, language?: PdfDocumentLanguage): string {
  const logo = s.logoUrl
    ? `<img class="wo-logo" src="${safePdfImageSrc(s.logoUrl)}" alt="Company logo" />`
    : "";
  return `<header class="wo-header">
    <section class="wo-company">
      ${logo}
      <div class="wo-company-copy">
        <h1>${escapeWorkOrderText(language === "en" ? s.companyNameEn : s.companyName)}</h1>
        ${language === "en" ? "" : `<div class="wo-company-en" dir="ltr">${escapeWorkOrderText(s.companyNameEn)}</div>`}
        <div class="wo-company-meta">
          <span>CR: ${escapeWorkOrderText(s.commercialReg)}</span>
          <span>VAT: ${escapeWorkOrderText(s.vatNumber)}</span>
          <span dir="ltr">${escapeWorkOrderText(s.phone)}</span>
          <span dir="ltr">${escapeWorkOrderText(s.email)}</span>
          ${language === "en" ? `<span>${escapeWorkOrderText(s.addressEn || "")}</span>` : `<span>${escapeWorkOrderText(s.address)}</span>`}
          ${language !== "en" && s.addressEn ? `<span dir="ltr">${escapeWorkOrderText(s.addressEn)}</span>` : ""}
        </div>
      </div>
    </section>
    <section class="wo-number-card">
      <div class="wo-document-title">${language === "en" ? "WORK ORDER" : "أمر عمل <span>/ WORK ORDER</span>"}</div>
      <strong dir="ltr">${escapeWorkOrderText(data.orderNumber)}</strong>
      <div class="wo-type">${isInsurance ? pdfLanguageLabel("تأمين / INSURANCE", "INSURANCE", language) : pdfLanguageLabel("عميل كاش / CASH CUSTOMER", "CASH CUSTOMER", language)}</div>
      <time dir="ltr">${escapeWorkOrderText(data.date)}</time>
    </section>
  </header>`;
}

export function getWorkOrderHtml(
  data: WorkOrderData,
  language?: PdfDocumentLanguage,
  options?: { includeHandwritingFields?: boolean },
): string {
  const s = getTemplateSettings();
  const text = (legacy: string, english: string) => pdfLanguageLabel(legacy, english, language);
  const isInsurance = data.workOrderType === "insurance";
  const value = (input: unknown, fallback = "—") => {
    const text = String(input ?? "").trim();
    return escapeWorkOrderText(text && text !== "-" ? text : fallback);
  };
  const workItems = (data.workItems || []).filter((item) => item?.title?.trim());
  const parts = (data.partsNeeded || []).filter((part) => part?.name?.trim());
  const diagnosis = String(data.description || "").trim();
  const fallbackWork = String(data.serviceType || "").trim();
  const laborCharge = Number(data.laborCost) || 0;
  const deposit = Number(data.depositApplied) || 0;
  const laborBalance = Math.max(0, laborCharge - deposit);

  const workRows = workItems.length
    ? workItems.map((item, index) => `<tr><td class="wo-index">${index + 1}</td><td>${value(item.title)}</td><td>${value(item.note)}</td></tr>`).join("")
    : `<tr><td class="wo-index">1</td><td>${value(fallbackWork)}</td><td>${value(diagnosis)}</td></tr>`;
  const partsRows = parts.length
    ? parts.map((part, index) => `<tr><td class="wo-index">${index + 1}</td><td>${value(part.name)}</td><td class="wo-center">${Math.max(1, Number(part.quantity) || 1)}</td><td>${value(part.notes)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="wo-empty">${text("لا توجد قطع غيار مطلوبة مسجلة / No required parts recorded", "No required parts recorded")}</td></tr>`;

  const financialSection = isInsurance ? "" : `
    ${sectionTitle("الاتفاق المالي", "Financial Agreement", language)}
    <div class="wo-financial-grid">
      <div><span>${text("أجرة العمل المتفق عليها<br/><small>Agreed labor charge</small>", "Agreed labor charge")}</span><strong>${omr(laborCharge)}</strong></div>
      <div><span>${text("دفعة مستلمة<br/><small>Advance received</small>", "Advance received")}</span><strong>${omr(deposit)}</strong></div>
      <div><span>${text("المتبقي من أجرة العمل<br/><small>Labor balance</small>", "Labor balance")}</span><strong>${omr(laborBalance)}</strong></div>
    </div>
    <p class="wo-agreement-note">${language === "en" ? "" : "أجرة العمل/الخدمة تُحتسب وفق الاتفاق، أما قطع الغيار فيتحمل العميل تكلفتها الفعلية وتُدفع مقدمًا أو عند انتهاء الخدمة حسب الاتفاق. هذا المستند أمر عمل وليس فاتورة ضريبية نهائية.<br/>"}<span dir="ltr">Labor/service charges are governed by the agreement. Spare parts are paid by the customer in advance or upon completion, as agreed. This work order is not a final tax invoice.</span></p>`;

  const signature = data.customerSignatureDataUrl
    ? `<img src="${escapeWorkOrderText(data.customerSignatureDataUrl)}" alt="Customer signature" />`
    : "";
  const stamp = s.stampEnabled && s.stampOnWorkOrder && s.stampUrl
    ? `<img src="${escapeWorkOrderText(s.stampUrl)}" alt="Company stamp" />`
    : "";

  const body = `<main class="wo-document">
    <section class="page wo-main-page">
      ${s.showWatermark ? `<div class="watermark">${escapeWorkOrderText(s.companyNameEn)}</div>` : ""}
      ${workOrderHeaderHtml(s, data, isInsurance, language)}

      <div class="wo-summary-grid">
        <section><h2>${text("بيانات العميل <span>/ CUSTOMER</span>", "CUSTOMER")}</h2><dl>
          <div><dt>${text("الاسم / Name", "Name")}</dt><dd>${value(data.customerName)}</dd></div>
          <div><dt>${text("الهاتف / Phone", "Phone")}</dt><dd dir="ltr">${value(data.customerPhone)}</dd></div>
        </dl></section>
        <section><h2>${text("بيانات المركبة <span>/ VEHICLE</span>", "VEHICLE")}</h2><dl>
          <div><dt>${text("الماركة والموديل / Make &amp; Model", "Make &amp; Model")}</dt><dd>${value([data.vehicleType, data.model, data.year].filter(Boolean).join(" "))}</dd></div>
          <div><dt>${text("رقم اللوحة / Plate No.", "Plate No.")}</dt><dd class="wo-emphasis" dir="ltr">${value(data.plateNumber)}</dd></div>
          <div><dt>${text("رقم الهيكل / VIN", "VIN")}</dt><dd class="wo-emphasis" dir="ltr">${value(data.vin)}</dd></div>
          ${data.color ? `<div><dt>${text("اللون / Color", "Color")}</dt><dd>${value(data.color)}</dd></div>` : ""}
          ${data.mileage ? `<div><dt>${text("العداد / Mileage", "Mileage")}</dt><dd dir="ltr">${value(data.mileage)} km</dd></div>` : ""}
        </dl></section>
      </div>

      <div class="wo-order-meta">
        <div><span>${text("نوع الخدمة / Service", "Service")}</span><strong>${value(data.serviceType)}</strong></div>
        <div><span>${text("الفني المسؤول / Technician", "Technician")}</span><strong>${value(data.technician)}</strong></div>
        <div><span>${text("الحالة / Status", "Status")}</span><strong>${value(language === "en" ? pdfControlledLabel(data.status, "workOrderStatus", "en") : data.status)}</strong></div>
        ${isInsurance ? `<div><span>${text("شركة التأمين / Insurance", "Insurance")}</span><strong>${value(data.insurance)}</strong></div><div><span>${text("رقم المطالبة / Claim No.", "Claim No.")}</span><strong dir="ltr">${value(data.claimNumber)}</strong></div>` : ""}
      </div>

      ${sectionTitle("الأعمال المطلوبة والمعتمدة", "Authorized Work", language)}
      <table class="wo-table"><thead><tr><th>#</th><th>${text("العمل / Work Item", "Work Item")}</th><th>${text("ملاحظات / Notes", "Notes")}</th></tr></thead><tbody>${workRows}</tbody></table>
      ${diagnosis && workItems.length ? `<div class="wo-diagnosis"><strong>${text("التشخيص والملاحظات / Diagnosis &amp; Notes", "Diagnosis &amp; Notes")}</strong><p>${value(diagnosis)}</p></div>` : ""}

      ${sectionTitle("قطع الغيار المطلوبة", "Required Spare Parts", language)}
      <table class="wo-table"><thead><tr><th>#</th><th>${text("اسم القطعة / Part", "Part")}</th><th class="wo-qty-heading">${text("الكمية / Qty", "Qty")}</th><th>${text("ملاحظات / Notes", "Notes")}</th></tr></thead><tbody>${partsRows}</tbody></table>
      ${financialSection}
      ${options?.includeHandwritingFields ? `
      <section class="wo-handwriting" aria-label="${text("متابعة الورشة", "Workshop follow-up")}">
        <div><strong>${text("ملاحظات الفني", "Technician notes")}</strong><div class="wo-writing-line"></div><div class="wo-writing-line"></div></div>
        <div><strong>${text("القطع الناقصة", "Missing parts")}</strong><div class="wo-writing-line"></div><div class="wo-writing-line"></div></div>
      </section>` : ""}

      ${sectionTitle("التفويض والشروط", "Authorization & Terms", language)}
      <ol class="wo-terms">
        <li>${language === "en" ? "" : "أفوض الشركة بتنفيذ أعمال الإصلاح المبينة أعلاه وفق المعتمد والاتفاق. "}<span dir="ltr">I authorize the company to perform the repair work listed above as approved and agreed.</span></li>
        <li>${language === "en" ? "" : "لا تتحمل الشركة مسؤولية أي عطل أو ضرر يحدث خارج إرادتها أو بسبب عيب سابق أو خفي. "}<span dir="ltr">The company is not liable for faults or damage beyond its control or arising from pre-existing or hidden defects.</span></li>
        <li>${language === "en" ? "" : "الورشة غير مسؤولة عن الأغراض الثمينة أو غير الثمينة المتروكة داخل المركبة. "}<span dir="ltr">The workshop is not responsible for valuable or non-valuable belongings left in the vehicle.</span></li>
        <li>${language === "en" ? "" : "تُحتسب أرضية بحد أقصى 5 ريالات عمانية عن كل يوم تأخير بعد إخطار العميل بجاهزية المركبة للاستلام، وذلك وفق الأنظمة المعمول بها. "}<span dir="ltr">Storage may be charged up to OMR 5 per delayed day after the customer is notified that the vehicle is ready, subject to applicable regulations.</span></li>
        <li>${language === "en" ? "" : "أي أعمال أو أضرار خفية إضافية تتطلب موافقة جديدة، وقد يتغير موعد التسليم بسبب القطع أو الموافقات أو ظروف خارجة عن السيطرة. "}<span dir="ltr">Additional hidden work requires further approval, and delivery may change due to parts, approvals, or circumstances beyond control.</span></li>
        ${isInsurance ? `<li>${language === "en" ? "" : "يخضع الإصلاح لموافقة شركة التأمين وحدود التغطية، ولا يتضمن أمر عمل التأمين أي أسعار أو أجور أو مبالغ. "}<span dir="ltr">Repairs remain subject to insurer approval and coverage limits; this insurance work order displays no prices, labor charges, or amounts.</span></li>` : ""}
      </ol>

      <div class="wo-approval-grid">
        <section>${signature}<div class="wo-sign-line"></div><strong>${text("توقيع العميل / Customer Signature", "Customer Signature")}</strong>${data.customerSignatureName ? `<small>${value(data.customerSignatureName)}</small>` : ""}${data.customerSignatureDate ? `<small dir="ltr">${value(data.customerSignatureDate)}</small>` : ""}</section>
        <section><div class="wo-sign-space"></div><div class="wo-sign-line"></div><strong>${text("اعتماد مدير الورشة / Workshop Manager Approval", "Workshop Manager Approval")}</strong></section>
        <section>${stamp}<strong>${text("ختم الشركة / Company Stamp", "Company Stamp")}</strong></section>
      </div>
      ${footerHtml(s, language)}
    </section>
  </main>`;

  const styles = `${getBaseStyles(s)}
    .wo-document{color:#142033}.wo-main-page{font-size:10.4px;line-height:1.55;padding:10mm 11mm 11mm;overflow-wrap:anywhere}
    .wo-header{display:grid;grid-template-columns:minmax(0,1fr) 58mm;gap:8mm;align-items:start;border-bottom:2px solid ${safePdfColor(s.primaryColor)};padding-bottom:5mm;margin-bottom:5mm;break-inside:avoid}
    .wo-company{display:flex;gap:4mm;align-items:flex-start;min-width:0}.wo-logo{width:22mm;height:22mm;object-fit:contain;flex:0 0 22mm}.wo-company-copy{min-width:0}
    .wo-company h1{font-size:16px;line-height:1.35;margin:0;color:#101d35}.wo-company-en{font-family:'Inter',sans-serif;font-size:10.5px;font-weight:700;line-height:1.35;margin-top:1mm;white-space:normal;word-spacing:1px}
    .wo-company-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5mm 4mm;margin-top:2mm;font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:7.8px;line-height:1.4;color:#536078}
    .wo-number-card{border:1px solid #c9d2df;border-top:4px solid ${safePdfColor(s.primaryColor)};border-radius:4px;padding:3mm 4mm;text-align:center;min-height:30mm;display:flex;flex-direction:column;justify-content:center}
    .wo-document-title{font-size:10px;font-weight:800}.wo-document-title span{font-family:'Inter',sans-serif;font-size:8px;color:#68758b}.wo-number-card>strong{font-family:'Inter',sans-serif;font-size:21px;line-height:1.15;margin:1.5mm 0;letter-spacing:.4px;color:#0b1730}.wo-type{font-size:8px;font-weight:700;color:${safePdfColor(s.primaryColor)}}.wo-number-card time{font-family:'Inter',sans-serif;font-size:8px;color:#64748b;margin-top:1mm}
    .wo-summary-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);align-items:start;gap:2.5mm;margin-bottom:2mm}
    .wo-summary-grid>section{min-width:0;border:1px solid #dce2ea;border-radius:4px;overflow:hidden;break-inside:avoid}
    .wo-summary-grid h2{margin:0;background:#f4f6f9;color:#13223a;padding:.9mm 2mm;font-size:10px;line-height:1.3}
    .wo-summary-grid h2 span{font-family:'Inter',sans-serif;font-size:8px;color:#6b778c}
    .wo-summary-grid dl{margin:0;padding:.5mm 2mm}
    .wo-summary-grid dl>div{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);align-items:baseline;gap:1.1mm;padding:.45mm 0;line-height:1.35;border-bottom:1px solid #edf0f4}
    .wo-summary-grid dl>div:last-child{border:0}
    .wo-summary-grid dt{font-size:8px;color:#536078}
    .wo-summary-grid dd{font-size:9.5px;font-weight:700;margin:0;min-width:0}
    .wo-emphasis{color:#a61b1b;font-size:10px!important;font-family:'Inter',sans-serif}
    .wo-order-meta{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);border:1px solid #dce2ea;border-radius:4px;margin-bottom:2mm;break-inside:avoid;line-height:1.35}
    .wo-order-meta>div{padding:.9mm 2mm;min-width:0}
    .wo-order-meta>div+div{border-inline-start:1px solid #e2e7ee}
    .wo-order-meta span{display:block;font-size:8px;color:#536078}
    .wo-order-meta strong{display:block;font-size:9.4px;margin-top:.35mm}
    .wo-table{font-size:9px;margin:2mm 0 3mm}.wo-table thead th{font-size:8.5px;padding:2mm 2.5mm;background:#142542}.wo-table thead .wo-qty-heading{white-space:nowrap}.wo-table tbody td{padding:1.8mm 2.5mm;vertical-align:top}.wo-index,.wo-center{text-align:center;width:10mm}.wo-empty{text-align:center;color:#8490a2;padding:4mm!important}.wo-diagnosis,.wo-agreement-note{border:1px solid #dce2ea;background:#fafbfc;border-radius:4px;padding:2.5mm 3mm;margin:2mm 0 3mm;line-height:1.6}.wo-diagnosis strong{display:block;font-size:8.5px;color:#667287}.wo-diagnosis p{margin-top:1mm}
    .wo-financial-grid{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid #d8e0ea;border-radius:4px;overflow:hidden;break-inside:avoid}.wo-financial-grid>div{padding:2.5mm 3mm;border-left:1px solid #e4e8ee}.wo-financial-grid>div:last-child{border-left:0}.wo-financial-grid span{font-size:8.4px;color:#5f6c80}.wo-financial-grid small{font-family:'Inter',sans-serif;font-size:7.2px}.wo-financial-grid strong{display:block;font-size:11px;margin-top:1mm}
    .wo-handwriting{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:4mm;margin:2mm 0;break-inside:avoid}
    .wo-handwriting strong{display:block;padding-bottom:.45mm;border-bottom:1px solid #aab4c2;font-size:9px;line-height:1.25}
    .wo-writing-line{height:5.3mm;border-bottom:1px solid #aab4c2}
    .wo-terms{margin:.6mm 0 1.2mm;padding-inline-start:4mm;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.8mm 4mm;line-height:1.32;font-size:8px}
    .wo-terms li{padding-inline-start:.5mm;break-inside:avoid}
    .wo-terms span{display:block;font-family:'Inter',sans-serif;direction:ltr;text-align:left;color:#45536a;font-size:7.2px;line-height:1.24;margin-top:.2mm}
    .wo-approval-grid{display:grid;grid-template-columns:1fr 1fr .8fr;gap:6mm;align-items:end;margin-top:1.5mm;break-inside:avoid;text-align:center}.wo-approval-grid section{min-height:16mm;display:flex;flex-direction:column;align-items:center;justify-content:flex-end}.wo-approval-grid img{max-width:34mm;max-height:10mm;object-fit:contain;margin:auto}.wo-sign-space{height:7mm}.wo-sign-line{border-top:1px solid #8c98a8;width:100%;margin-bottom:1mm}.wo-approval-grid strong{font-size:8px}.wo-approval-grid small{display:block;font-size:7px;color:#68758b;margin-top:.3mm}
    @page{size:A4;margin:0}
    @media print{.wo-main-page{min-height:297mm;padding:7mm 9mm 10mm;zoom:.96;width:104.1667%}.wo-header{grid-template-columns:minmax(0,1fr) 58mm;margin-bottom:3.5mm;padding-bottom:3.5mm}.wo-document .section-title{margin:2.2mm 0 1.2mm;font-size:10.5px}.wo-document .section-title .en{font-size:8px}.wo-main-page>.footer{position:absolute!important;bottom:2.5mm;right:9mm;left:9mm;margin:0!important}}
  `;
  return wrapHtml(`Work Order ${data.orderNumber}`, styles, body, language);
}

export async function generateWorkOrderPdf(data: WorkOrderData) {
  // ابنِ QR التتبع مسبقاً قبل توليد الـ HTML
  await buildTrackingQrDataUrl(data.trackingToken);
  const html = getWorkOrderHtml(data);
  openSanitizedPdfWindow(html);
}

// ===== INSPECTION =====
export function getInspectionHtml(data: InspectionData): string {
  const custom = tryCustomTemplate("inspection", { ...data, ...getTemplateSettings() }, `Inspection ${data.inspectionId}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const statusEn = data.status === 'مكتمل' ? 'Completed' : data.status === 'قيد التنفيذ' ? 'In Progress' : data.status;
  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'تقرير فحص ومعاينة', 'INSPECTION REPORT', data.inspectionId, data.date)}

    ${sectionTitle('معلومات الفحص', 'Inspection Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('رقم أمر العمل:', 'Work Order No.')}<span class="value">${escapeHtml(data.workOrderId)}</span></div>
      <div class="info-row">${lbl('العميل:', 'Customer')}<span class="value">${escapeHtml(data.customerName)}</span></div>
      <div class="info-row">${lbl('السيارة:', 'Vehicle')}<span class="value">${escapeHtml(data.vehicleInfo)}</span></div>
      <div class="info-row">${lbl('نوع الضرر:', 'Damage Type')}<span class="value">${escapeHtml(data.damageType)}</span></div>
      <div class="info-row">${lbl('عدد الصور:', 'Photos Count')}<span class="value">${escapeHtml(data.photoCount)} ${bi('صورة', 'photos')}</span></div>
      <div class="info-row">${lbl('الحالة:', 'Status')}<span class="value"><span class="status-badge ${data.status === 'مكتمل' ? 'status-completed' : 'status-progress'}">${escapeHtml(data.status)}<span class="en">${escapeHtml(statusEn)}</span></span></span></div>
    </div>

    ${sectionTitle('تفاصيل الأضرار', 'Damage Details')}
    <div style="border:2px dashed #ddd;border-radius:12px;padding:30px;text-align:center;margin:12px 0;min-height:180px;display:flex;align-items:center;justify-content:center;">
      <div style="color:#aaa;font-size:12px;">
        <div style="font-size:40px;margin-bottom:8px;">ًںڑ—</div>
        مخطط الأضرار على السيارة
        <div style="font-family:'Inter',sans-serif;font-size:10px;margin-top:3px;">Vehicle Damage Diagram</div>
      </div>
    </div>

    ${data.notes
      ? `<div class="notes-box"><span class="label-en">Inspector Notes</span><strong>ملاحظات الفاحص:</strong> ${escapeHtml(data.notes)}</div>`
      : `<div class="notes-box"><span class="label-en">Inspector Notes</span><strong>ملاحظات الفاحص:</strong> تم فحص السيارة وتوثيق الأضرار الموضحة أعلاه. / Vehicle inspected and damages documented above.</div>`}

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">توقيع الفاحص<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Inspector Signature</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">توقيع المدير<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Manager Signature</span></div></div>
    </div>
    ${stampSignatureHtml(s, "inspection")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Inspection ${data.inspectionId}`, getBaseStyles(s), body);
}

export function generateInspectionPdf(data: InspectionData) {
  const html = getInspectionHtml(data);
  openSanitizedPdfWindow(html);
}

// ===== QUOTE =====
function quoteStyles() {
  return `
    .quote-page{padding:8mm 9mm 10mm;line-height:1.32}
    .quote-page .header{gap:4mm;border-bottom-width:2px;padding-bottom:2mm;margin-bottom:2.5mm}
    .quote-page .company-info{min-width:0;overflow-wrap:anywhere}
    .quote-page .company-info:has(>img){display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:2.5mm;align-content:start}
    .quote-page .company-info>img{grid-row:1 / span 3;max-width:26mm!important;max-height:15mm!important;margin:0!important}
    .quote-page .company-info h1{font-size:16px;line-height:1.25;margin-bottom:.45mm}
    .quote-page .company-info .en-name{font-size:10.5px;line-height:1.25;margin-bottom:.6mm}
    .quote-page .company-info .details{font-size:8.7px;line-height:1.27;color:#455469}
    .quote-page .doc-badge{flex:0 1 auto;align-self:start;min-width:55mm;max-width:44%;padding:1.8mm 3mm}
    .quote-page .doc-badge .number{font-size:16px;line-height:1.35;margin:.6mm 0;white-space:nowrap}
    .quote-page.quote-long-number .doc-badge .number{white-space:normal;overflow-wrap:anywhere}
    .quote-page .doc-badge .date{line-height:1.35}
    .quote-page .section-title{font-size:11.5px;line-height:1.25;margin:2mm 0 1.1mm}
    .quote-page .section-title .en{font-size:8.5px;color:#455469}
    .quote-page .info-grid{grid-template-columns:minmax(0,1.1fr) minmax(0,1fr) minmax(0,.65fr);gap:1.4mm 3mm;margin-bottom:2mm}
    .quote-page .info-row{display:block;min-width:0;padding:.55mm 2mm .7mm;border:1px solid #dfe5ec;border-radius:3px;background:#f8fafc;overflow-wrap:anywhere}
    .quote-page .info-row .label{display:flex;align-items:baseline;flex-wrap:wrap;column-gap:1mm;min-width:0;font-size:9px;line-height:1.25;color:#455469}
    .quote-page .info-row .label .en{font-size:8px;color:inherit;white-space:nowrap}
    .quote-page .info-row .value{display:block;font-size:11px;font-weight:700;margin-top:.45mm}
    .quote-page .quote-items{table-layout:fixed;border-collapse:collapse;letter-spacing:0;margin:0 0 1mm}
    .quote-page .quote-items thead th{padding:1.45mm 2mm;font-size:10.5px;vertical-align:middle;background:#20243a}
    .quote-page .quote-items thead th .en{font-size:8px;line-height:1.2;color:#e3e7f0;letter-spacing:0}
    .quote-page .quote-items tbody td{padding:1.1mm 2mm;line-height:1.3;vertical-align:middle;border-color:#dfe4ea}
    .quote-page .quote-items tbody tr:nth-child(even){background:#f7f9fb}
    .quote-page .quote-index,.quote-page .quote-qty{text-align:center;direction:ltr;font-variant-numeric:tabular-nums}
    .quote-page .quote-index{color:#455469}
    .quote-page .quote-description{font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere}
    .quote-page .quote-price,.quote-page .quote-line-total{direction:ltr;text-align:right;white-space:nowrap;font-size:12px;line-height:1.25;font-weight:700;color:#172235;font-variant-numeric:tabular-nums}
    .quote-page .quote-line-total{font-size:12.5px;font-weight:800}
    .quote-page .currency{white-space:nowrap;font-variant-numeric:tabular-nums}
    .quote-page .quote-currency-code{font-size:.84em;margin-inline-start:.22em}
    .quote-page .quote-summary{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(76mm,1fr);gap:3mm;align-items:start;margin-top:2.5mm}
    .quote-page .totals-box{grid-column:2;grid-row:1;margin:0;width:auto;border-width:1px}
    .quote-page .totals-row{display:grid;grid-template-columns:minmax(0,1fr) max-content;gap:2mm;padding:1.45mm 2.5mm;line-height:1.32;font-size:11px}
    .quote-page .totals-row .bi{display:block;line-height:1.32}
    .quote-page .totals-row .bi .ar,.quote-page .totals-row .bi .en{display:block;white-space:nowrap}
    .quote-page .totals-row .bi .en{font-size:8.5px;line-height:1.3;margin-top:.4mm;color:#455469}
    .quote-page .totals-row .amount{font-size:12px;font-weight:700;white-space:nowrap}
    .quote-page .totals-row.total{min-height:0;font-size:12.5px;background:#234e3c}
    .quote-page .totals-row.total .bi .en{color:#e6f0e8}
    .quote-page .totals-row.total .amount{font-size:14px}
    .quote-page .notes-box{grid-column:1;grid-row:1;margin:0;padding:1.5mm 2.2mm;border-right:0;border-inline-start:2px solid currentColor;font-size:9px;line-height:1.4;color:#455469}
    .quote-page .notes-box strong{font-size:10px;color:#172235}
    .quote-page .notes-box .quote-term-en{color:#455469}
    .quote-page .quote-approval{display:flex;justify-content:space-between;gap:10mm;padding-top:6mm;margin-bottom:1.4mm}
    .quote-page .quote-approval>div{width:48mm;border-top:1px solid #a1acb9;padding-top:1mm;text-align:center;font-size:9px;color:#455469}
    .quote-page .quote-approval span{display:block;font-family:'Inter',sans-serif;font-size:8px}
    .quote-page .pdf-signature-stamp{margin-top:2mm}
    html .page.quote-page .footer{margin-top:2mm!important;position:static!important;padding-top:1mm;color:#536278}
    .quote-page .quote-watermark{position:absolute;inset:0;overflow:hidden;pointer-events:none}
    .quote-page .quote-watermark .watermark{max-width:85%;white-space:normal;overflow-wrap:anywhere;text-align:center;font-size:52px;line-height:1.2}
    .quote-page>.quote-continuation{display:none}
    .quote-page[data-pdf-continuation]>.quote-continuation{display:flex;align-items:center;justify-content:space-between;gap:4mm;margin-bottom:2.4mm;padding-bottom:1.7mm;border-bottom:2px solid #234e3c;font-size:11px;line-height:1.3;color:#172235}
    .quote-page .quote-continuation>div{display:flex;align-items:baseline;flex-wrap:wrap;gap:1mm 2.5mm}
    .quote-page .quote-continuation strong{font-size:13px}
    .quote-page .quote-page-number{white-space:nowrap}
  `;
}

export function getQuoteHtml(data: InvoiceData & { quoteNumber: string }, language?: PdfDocumentLanguage): string {
  // Existing custom schemas have no language contract; explicit English fallback
  // uses this canonical renderer. Default/Arabic callers keep their custom template.
  const custom = language === "en" ? null : tryCustomTemplate("quote", { ...data, ...getTemplateSettings() }, `Quote ${data.quoteNumber}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const quoteAmount = (value: number) =>
    `<span class="currency" dir="ltr">${formatMoney(value, { withSymbol: false })}<span class="quote-currency-code">&nbsp;${escapeHtml(s.currencyCode || "OMR")}</span></span>`;
  const itemsHtml = data.items.map((item, i) => `
    <tr>
      <td class="quote-index">${i + 1}</td>
      <td class="quote-description">${escapeHtml(item.description)}</td>
      <td class="quote-qty">${escapeHtml(item.quantity)}</td>
      <td class="quote-price">${quoteAmount(item.unitPrice)}</td>
      <td class="quote-line-total">${quoteAmount(item.total)}</td>
    </tr>`).join('');

  const body = `<div class="page quote-page${data.quoteNumber.length > 20 ? " quote-long-number" : ""}" data-pdf-fixed-form="sales-quote">
    <header class="quote-continuation" data-pdf-continuation-header>
      <div><strong>${pdfLanguageLabel("عرض السعر · متابعة", "Quotation · continued", language)}</strong>
        <bdi dir="ltr">${escapeHtml(data.quoteNumber)}</bdi>
        <bdi dir="ltr">${escapeHtml(data.date)}</bdi>
      </div>
      <span class="quote-page-number">${pdfLanguageLabel("صفحة", "Page", language)} <bdi data-pdf-page-number dir="ltr"></bdi></span>
    </header>
    ${s.showWatermark ? `<div class="quote-watermark" data-pdf-flow-decoration aria-hidden="true"><div class="watermark">${escapeHtml(s.companyNameEn)}</div></div>` : ''}
    ${headerHtml(s, 'عرض سعر', 'PRICE QUOTATION', data.quoteNumber, data.date, 'background:linear-gradient(135deg,#2d6a4f,#1b4332);', language)}

    ${sectionTitle('معلومات العميل', 'Customer Information', language)}
    <div class="info-grid">
      <div class="info-row">${lbl('اسم العميل:', 'Customer Name', language)}<span class="value">${escapeHtml(data.customerName)}</span></div>
      <div class="info-row">${lbl('السيارة:', 'Vehicle', language)}<span class="value">${escapeHtml(data.vehicleInfo)}</span></div>
      <div class="info-row">${lbl('رقم اللوحة:', 'Plate Number', language)}<span class="value">${escapeHtml(data.plateNumber)}</span></div>
    </div>

    ${sectionTitle('تفاصيل العرض', 'Quotation Details', language)}
    <table class="quote-items"><colgroup>
      <col style="width:8mm" /><col /><col style="width:15mm" /><col style="width:34mm" /><col style="width:36mm" />
    </colgroup><thead><tr>
      ${th('#', 'No.', 'text-align:center;', language)}
      ${th('الوصف', 'Description', '', language)}
      ${th('الكمية', 'Qty', 'text-align:center;', language)}
      ${th('سعر الوحدة قبل الضريبة', 'Unit price excl. VAT', 'text-align:center;', language)}
      ${th('المجموع قبل الضريبة', 'Line total excl. VAT', 'text-align:center;', language)}
    </tr></thead><tbody>${itemsHtml}</tbody></table>

    <div class="quote-closing" data-pdf-keep-together>
      <div class="quote-summary">
        <div class="totals-box">
          <div class="totals-row"><span>${bi('المجموع الفرعي', 'Subtotal', language)}</span><span class="amount">${quoteAmount(data.subtotal)}</span></div>
          <div class="totals-row"><span>${bi('ضريبة القيمة المضافة', 'VAT', language)}</span><span class="amount">${quoteAmount(data.vat)}</span></div>
          <div class="totals-row total"><span>${bi('الإجمالي', 'Grand Total', language)}</span><span class="amount">${quoteAmount(data.total)}</span></div>
        </div>
        <div class="notes-box">
          <strong>${pdfLanguageLabel("شروط العرض / Quote Terms &amp; Conditions", "Quote Terms &amp; Conditions", language)}</strong>
          <div>• ${language === "en" ? "" : "هذا العرض ساري المفعول لمدة 15 يوماً من تاريخ الإصدار. / "}<span class="quote-term-en">This quote is valid for 15 days from the issue date.</span></div>
          <div>• ${language === "en" ? "" : "الإجمالي النهائي شامل ضريبة القيمة المضافة. / "}<span class="quote-term-en">The grand total includes VAT.</span></div>
          <div>• ${language === "en" ? "" : "يتم البدء بالعمل بعد اعتماد العرض من قبل العميل. / "}<span class="quote-term-en">Work commences upon customer approval.</span></div>
        </div>
      </div>
      <div class="quote-approval">
        <div>${language === "en" ? "" : "توقيع العميل"}<span>Customer Signature</span></div>
        <div>${language === "en" ? "" : "المدير المسؤول"}<span>Authorized Manager</span></div>
      </div>
      ${stampSignatureHtml(s, "quote", language)}
      ${footerHtml(s, language)}
    </div>
  </div>`;
  return wrapHtml(`Quote ${data.quoteNumber}`, getBaseStyles(s) + quoteStyles(), body, language);
}

export function generateQuotePdf(data: InvoiceData & { quoteNumber: string }) {
  const html = getQuoteHtml(data);
  openSanitizedPdfWindow(html);
}

// ===== DEPOSIT RECEIPT =====
export interface DepositReceiptData {
  receiptNumber: string;
  date: string;
  customerName: string;
  customerPhone?: string;
  plateNumber?: string;
  vehicleInfo?: string;
  amount: number;
  paymentMethod: string;
  scope: "customer" | "vehicle";
  notes?: string;
}

export function getDepositReceiptHtml(data: DepositReceiptData): string {
  const custom = tryCustomTemplate("deposit_receipt", { ...data, ...getTemplateSettings() }, `Deposit ${data.receiptNumber}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const scopeLabel = data.scope === "vehicle" ? "عربون مرتبط بسيارة" : "عربون عام للعميل";
  const scopeLabelEn = data.scope === "vehicle" ? "Vehicle-linked Deposit" : "General Customer Deposit";

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'سند قبض عربون', 'DEPOSIT RECEIPT', data.receiptNumber, data.date, 'background:linear-gradient(135deg,#2d6a4f,#1b4332);')}

    ${sectionTitle('بيانات العربون', 'Deposit Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('اسم العميل:', 'Customer Name')}<span class="value">${escapeHtml(data.customerName)}</span></div>
      ${data.customerPhone ? `<div class="info-row">${lbl('رقم الهاتف:', 'Phone')}<span class="value" style="direction:ltr;font-family:'Inter',sans-serif;">${escapeHtml(data.customerPhone)}</span></div>` : ''}
      ${data.plateNumber ? `<div class="info-row">${lbl('رقم اللوحة:', 'Plate No.')}<span class="value">${escapeHtml(data.plateNumber)}</span></div>` : ''}
      ${data.vehicleInfo ? `<div class="info-row">${lbl('السيارة:', 'Vehicle')}<span class="value">${escapeHtml(data.vehicleInfo)}</span></div>` : ''}
      <div class="info-row">${lbl('نوع العربون:', 'Deposit Type')}<span class="value">${scopeLabel} <span style="color:#999;font-family:'Inter',sans-serif;font-size:9px;">/ ${scopeLabelEn}</span></span></div>
      <div class="info-row">${lbl('طريقة الدفع:', 'Payment Method')}<span class="value">${escapeHtml(data.paymentMethod)}</span></div>
    </div>

    <div style="margin:24px 0;padding:24px;background:linear-gradient(135deg,#2d6a4f,#1b4332);color:white;border-radius:12px;text-align:center;">
      <div style="font-size:11px;opacity:0.85;margin-bottom:6px;">المبلغ المستلم <span style="font-family:'Inter',sans-serif;">/ Amount Received</span></div>
      <div style="font-size:32px;font-weight:700;font-family:'Inter',sans-serif;direction:ltr;">${data.amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 3 })} OMR</div>
    </div>

    ${data.notes ? `<div class="notes-box"><span class="label-en">Notes</span><strong>ملاحظات:</strong> ${escapeHtml(data.notes)}</div>` : ''}

    <div class="notes-box" style="margin-top:14px;background:#fff8e1;border-right-color:#d4a537;">
      <strong>تنويه:</strong> هذا المبلغ يُعتبر عربوناً ${data.scope === "vehicle" ? `مرتبطاً بالسيارة (${escapeHtml(data.plateNumber || "")})` : "عاماً للعميل"} ويُخصم من الفاتورة النهائية لاحقاً.
      <span style="display:block;color:#999;font-family:'Inter',sans-serif;font-size:9px;margin-top:3px;">Notice: This amount is considered a ${data.scope === "vehicle" ? "vehicle-linked" : "general customer"} deposit and will be deducted from the final invoice.</span>
    </div>

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">توقيع العميل<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Customer Signature</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المحاسب<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Cashier / Accountant</span></div></div>
    </div>

    ${stampSignatureHtml(s, "voucher")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Deposit ${data.receiptNumber}`, getBaseStyles(s), body);
}

// ===== ADVANCED CUSTOM INVOICE/QUOTE (with custom fields + per-line discount/tax) =====
export interface AdvancedDocLine {
  description: string;
  quantity: number;
  unitPrice: number;
  discount: number; // percent
  tax: number;      // percent
}

export interface AdvancedDocData {
  docType: "invoice" | "quote";
  template: "default" | "modern" | "classic";
  number: string;
  issueDate: string;
  dueDate?: string;
  customerName: string;
  paymentTerms?: string;
  customFields: { label: string; value: string }[];
  items: AdvancedDocLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  notes?: string;
}

export function getAdvancedDocHtml(data: AdvancedDocData): string {
  const s = getTemplateSettings();
  const isInvoice = data.docType === "invoice";
  const docLabelAr = isInvoice ? "فاتورة ضريبية" : "عرض سعر";
  const docLabelEn = isInvoice ? "TAX INVOICE" : "QUOTATION";

  // Apply template variations
  const tplStyles = data.template === "modern"
    ? `.header{background:linear-gradient(135deg,${safePdfColor(s.primaryColor)}15,transparent);padding:18px;border-radius:10px;border-bottom:none;}thead th{background:${safePdfColor(s.primaryColor)};}`
    : data.template === "classic"
    ? `.header{border-bottom:4px double ${safePdfColor(s.primaryColor)};}thead th{background:#2c2c2c;}.totals-row.total{background:#2c2c2c;}`
    : "";

  const customFieldsHtml = data.customFields.filter(f => f.value).map(f => `
    <div class="info-row"><span class="label">${escapeHtml(f.label)}</span><span class="value">${escapeHtml(f.value)}</span></div>
  `).join('');

  const itemsHtml = data.items.filter(i => i.description.trim()).map((item, i) => {
    const line = item.quantity * item.unitPrice;
    const afterDisc = line - (line * item.discount) / 100;
    const lineTotal = afterDisc; // VAT shown separately in totals — never add to line
    return `<tr>
      <td style="text-align:center;color:#888;">${i + 1}</td>
      <td>${escapeHtml(item.description)}</td>
      <td style="text-align:center;">${escapeHtml(item.quantity)}</td>
      <td style="text-align:center;">${omr(item.unitPrice)}</td>
      <td style="text-align:center;color:#666;">${escapeHtml(item.discount)}%</td>
      <td style="text-align:center;color:#666;">${escapeHtml(item.tax)}%</td>
      <td style="text-align:center;font-weight:600;">${omr(lineTotal)}</td>
    </tr>`;
  }).join('');

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, docLabelAr, docLabelEn, data.number, data.issueDate)}

    ${sectionTitle('معلومات العميل', 'Customer Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('اسم العميل:', 'Customer Name')}<span class="value">${escapeHtml(data.customerName)}</span></div>
      ${data.dueDate ? `<div class="info-row">${lbl('تاريخ الاستحقاق:', 'Due Date')}<span class="value">${escapeHtml(data.dueDate)}</span></div>` : ''}
      ${data.paymentTerms ? `<div class="info-row" style="grid-column:1/-1">${lbl('شروط الدفع:', 'Payment Terms')}<span class="value">${escapeHtml(data.paymentTerms)}</span></div>` : ''}
      ${customFieldsHtml}
    </div>

    ${sectionTitle(isInvoice ? 'تفاصيل الفاتورة' : 'تفاصيل عرض السعر', isInvoice ? 'Invoice Details' : 'Quote Details')}
    <table><thead><tr>
      ${th('#', 'No.', 'width:36px;text-align:center;')}
      ${th('الوصف', 'Description')}
      ${th('الكمية', 'Qty', 'width:55px;text-align:center;')}
      ${th('السعر', 'Price', 'width:115px;text-align:center;')}
      ${th('خصم', 'Disc', 'width:50px;text-align:center;')}
      ${th('ضريبة', 'Tax', 'width:55px;text-align:center;')}
      ${th('الإجمالي', 'Total', 'width:130px;text-align:center;')}
    </tr></thead><tbody>${itemsHtml}</tbody></table>

    <div class="totals-box">
      <div class="totals-row"><span>${bi('المجموع الفرعي', 'Subtotal')}</span><span class="amount">${omr(data.subtotal)}</span></div>
      ${data.discountTotal > 0 ? `<div class="totals-row"><span>${bi('الخصم', 'Discount')}</span><span class="amount" style="color:#c33">- ${omr(data.discountTotal)}</span></div>` : ''}
      <div class="totals-row"><span>${bi('الضريبة', 'VAT')}</span><span class="amount">${omr(data.taxTotal)}</span></div>
      <div class="totals-row total"><span>${bi('الإجمالي', 'Grand Total')}</span><span class="amount">${omr(data.total)}</span></div>
    </div>

    ${data.notes ? `<div class="notes-box"><span class="label-en">Notes / ملاحظات</span>${escapeHtml(data.notes)}</div>` : ''}

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">توقيع العميل<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Customer Signature</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">${isInvoice ? 'المحاسب المسؤول' : 'مدير المبيعات'}<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">${isInvoice ? 'Accountant' : 'Sales Manager'}</span></div></div>
    </div>

    ${stampSignatureHtml(s, isInvoice ? "invoice" : "quote")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`${docLabelEn} ${data.number}`, getBaseStyles(s) + tplStyles, body);
}

// ===== VEHICLE CARD =====
export interface VehicleCardData {
  plate: string;
  type: string;
  vin: string;
  year?: string;
  color?: string;
  mileage?: string;
  owner: string;
  ownerPhone?: string;
  visits: number;
  totalSpent: number;
  lastVisit: string;
  notes?: string;
  workOrders?: {
    orderNumber: string;
    date: string;
    serviceType: string;
    status: string;
    technician: string;
    cost: number;
    description?: string;
  }[];
  photoPairs?: {
    workOrderId?: string;
    date: string;
    beforeUrl: string;
    afterUrl: string;
    caption?: string;
  }[];
  claims?: {
    claimNumber: string;
    insuranceCompany: string;
    estimatedAmount: number;
    approvedAmount?: number;
    status: string;
  }[];
}

export function getVehicleCardHtml(data: VehicleCardData): string {
  const custom = tryCustomTemplate("vehicle_card", { ...data, ...getTemplateSettings() }, `Vehicle ${data.plate}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const today = new Date().toISOString().split("T")[0];

  const ordersHtml = (data.workOrders || []).length === 0
    ? `<div style="padding:14px;text-align:center;color:#aaa;font-size:11px;background:#fafafa;border-radius:6px;">لا يوجد سجل عمليات / No work orders</div>`
    : `<table><thead><tr>
        ${th('رقم الأمر', 'Order #', 'width:90px;')}
        ${th('التاريخ', 'Date', 'width:80px;text-align:center;')}
        ${th('نوع الخدمة', 'Service')}
        ${th('الفني', 'Technician', 'width:110px;')}
        ${th('الحالة', 'Status', 'width:90px;text-align:center;')}
        ${th('التكلفة', 'Cost', 'width:110px;text-align:center;')}
      </tr></thead><tbody>
      ${data.workOrders!.map(o => `
        <tr>
          <td style="font-family:'Inter',sans-serif;font-weight:600;color:${safePdfColor(s.primaryColor)};">${escapeHtml(o.orderNumber)}</td>
          <td style="text-align:center;font-family:'Inter',sans-serif;color:#666;">${escapeHtml(o.date)}</td>
          <td>${escapeHtml(o.serviceType)}${o.description ? `<div style="font-size:9.5px;color:#999;margin-top:2px;">${escapeHtml(o.description)}</div>` : ''}</td>
          <td style="color:#555;">${escapeHtml(o.technician)}</td>
          <td style="text-align:center;"><span style="font-size:9.5px;padding:2px 8px;border-radius:10px;background:#f0f0f0;color:#555;">${escapeHtml(o.status)}</span></td>
          <td style="text-align:center;font-weight:600;">${omr(o.cost)}</td>
        </tr>`).join('')}
      </tbody></table>`;

  const photoPairsHtml = (data.photoPairs || []).length === 0 ? '' : `
    ${sectionTitle('صور قبل / بعد', 'Before / After Photos')}
    <div style="display:grid;grid-template-columns:1fr;gap:14px;margin-bottom:14px;">
      ${data.photoPairs!.map(p => `
        <div style="border:1px solid #eee;border-radius:8px;padding:10px;background:#fafafa;page-break-inside:avoid;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:10.5px;">
            <strong style="color:${safePdfColor(s.primaryColor)};">${escapeHtml(p.caption || 'مرحلة الإصلاح')}</strong>
            <span style="color:#888;font-family:'Inter',sans-serif;">${p.workOrderId ? escapeHtml(p.workOrderId) + ' • ' : ''}${escapeHtml(p.date)}</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div>
              <div style="font-size:9.5px;color:#888;margin-bottom:4px;text-align:center;font-weight:600;">قبل / Before</div>
              <img src="${safePdfImageSrc(p.beforeUrl)}" style="width:100%;height:140px;object-fit:cover;border-radius:6px;border:1px solid #ddd;" crossorigin="anonymous"/>
            </div>
            <div>
              <div style="font-size:9.5px;color:${safePdfColor(s.primaryColor)};margin-bottom:4px;text-align:center;font-weight:600;">بعد / After</div>
              <img src="${safePdfImageSrc(p.afterUrl)}" style="width:100%;height:140px;object-fit:cover;border-radius:6px;border:2px solid ${safePdfColor(s.primaryColor)};" crossorigin="anonymous"/>
            </div>
          </div>
        </div>
      `).join('')}
    </div>`;

  const claimsHtml = (data.claims || []).length === 0 ? '' : `
    ${sectionTitle('مطالبات التأمين المرتبطة', 'Linked Insurance Claims')}
    <table><thead><tr>
      ${th('رقم المطالبة', 'Claim #', 'width:110px;')}
      ${th('شركة التأمين', 'Insurance Company')}
      ${th('المقدر', 'Estimated', 'width:110px;text-align:center;')}
      ${th('المعتمد', 'Approved', 'width:110px;text-align:center;')}
      ${th('الحالة', 'Status', 'width:90px;text-align:center;')}
    </tr></thead><tbody>
    ${data.claims!.map(c => `
      <tr>
        <td style="font-family:'Inter',sans-serif;font-weight:600;">${escapeHtml(c.claimNumber)}</td>
        <td>${escapeHtml(c.insuranceCompany)}</td>
        <td style="text-align:center;">${omr(c.estimatedAmount)}</td>
        <td style="text-align:center;">${c.approvedAmount ? omr(c.approvedAmount) : '-'}</td>
        <td style="text-align:center;font-size:9.5px;">${escapeHtml(c.status)}</td>
      </tr>`).join('')}
    </tbody></table>`;

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'بطاقة سيارة', 'VEHICLE CARD', data.plate, today)}

    ${sectionTitle('معلومات السيارة والمالك', 'Vehicle & Owner Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('رقم اللوحة:', 'Plate Number')}<span class="value">${escapeHtml(data.plate)}</span></div>
      <div class="info-row">${lbl('النوع/الموديل:', 'Make/Model')}<span class="value">${escapeHtml(data.type)}</span></div>
      <div class="info-row">${lbl('السنة:', 'Year')}<span class="value">${escapeHtml(data.year || '-')}</span></div>
      <div class="info-row">${lbl('اللون:', 'Color')}<span class="value">${escapeHtml(data.color || '-')}</span></div>
      <div class="info-row">${lbl('رقم الهيكل:', 'VIN')}<span class="value" style="font-family:'Inter',sans-serif;font-size:10.5px;">${escapeHtml(data.vin || '-')}</span></div>
      <div class="info-row">${lbl('عداد المسافة:', 'Mileage')}<span class="value">${escapeHtml(data.mileage || '-')}</span></div>
      <div class="info-row">${lbl('المالك:', 'Owner')}<span class="value">${escapeHtml(data.owner)}</span></div>
      <div class="info-row">${lbl('الهاتف:', 'Phone')}<span class="value" style="direction:ltr;font-family:'Inter',sans-serif;text-align:right;">${escapeHtml(data.ownerPhone || '-')}</span></div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0 18px;">
      <div style="padding:12px;background:linear-gradient(135deg,${safePdfColor(s.primaryColor)}11,${safePdfColor(s.primaryColor)}05);border-right:3px solid ${safePdfColor(s.primaryColor)};border-radius:6px;">
        <div style="font-size:9.5px;color:#888;">عدد الزيارات / Visits</div>
        <div style="font-size:20px;font-weight:700;color:${safePdfColor(s.primaryColor)};font-family:'Inter',sans-serif;">${escapeHtml(data.visits)}</div>
      </div>
      <div style="padding:12px;background:#fafafa;border-right:3px solid #4caf50;border-radius:6px;">
        <div style="font-size:9.5px;color:#888;">إجمالي الإنفاق / Total Spent</div>
        <div style="font-size:16px;font-weight:700;color:#1a1a2e;">${omr(data.totalSpent)}</div>
      </div>
      <div style="padding:12px;background:#fafafa;border-right:3px solid #2196f3;border-radius:6px;">
        <div style="font-size:9.5px;color:#888;">آخر زيارة / Last Visit</div>
        <div style="font-size:13px;font-weight:600;color:#1a1a2e;font-family:'Inter',sans-serif;">${escapeHtml(data.lastVisit)}</div>
      </div>
    </div>

    ${sectionTitle('سجل أوامر العمل', 'Work Orders History')}
    ${ordersHtml}

    ${claimsHtml}

    ${photoPairsHtml}

    ${data.notes ? `<div class="notes-box"><span class="label-en">Notes</span><strong>ملاحظات:</strong> ${escapeHtml(data.notes)}</div>` : ''}

    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Vehicle ${data.plate}`, getBaseStyles(s), body);
}

// ===== INSURANCE COST ESTIMATE =====
// قالب تقدير تكلفة إصلاح موجَّه لشركات التأمين — نفس بنية محرر الفواتير
export interface InsuranceEstimateData extends AdvancedDocData {
  insuranceCompany: string;
  claimNumber: string;
  policyNumber?: string;
  vehiclePlate?: string;
  vehicleInfo?: string;
  incidentDate?: string;
  incidentDescription?: string;
  // Official insurance company identifiers (shown in header for invoices/estimates)
  insuranceCommercialRegistration?: string;
  insuranceTaxNumber?: string;
  insurancePoBox?: string;
  insuranceBranchCity?: string;
  insuranceAddress?: string;
  insurancePhone?: string;
  insuranceEmail?: string;
  // Bank details (shown only on the tax-invoice footer for transfers)
  insuranceBankName?: string;
  insuranceIban?: string;
  insuranceBankAccountName?: string;
  /** شروط مخصصة قابلة للتعديل — تستبدل الشروط الافتراضية */
  customTerms?: string;
}

// Keep estimate legibility changes local to this document: the base styles are
// shared by invoices, receipts and work orders.
function getInsuranceEstimateStyles(): string {
  return `
    .page.insurance-estimate-page{padding:9mm 12mm!important;color:#17243b}
    .insurance-estimate-page .header{margin-bottom:6px;padding-bottom:8px}
    .insurance-estimate-page .company-info img{max-height:42px!important;margin-bottom:4px!important}
    .insurance-estimate-page .company-info .details{font-size:10px;color:#475569;line-height:1.5}
    .insurance-estimate-page .doc-badge .label-ar{font-size:12px}
    .insurance-estimate-page .doc-badge .label-en,
    .insurance-estimate-page .doc-badge .date{font-size:10px;opacity:1}
    .insurance-estimate-page .section-title{font-size:14px;margin:8px 0 6px}
    .insurance-estimate-page .section-title .en{font-size:10.5px;color:#475569;letter-spacing:0.3px}
    .insurance-estimate-page .info-grid{gap:3px 20px;margin-bottom:6px}
    .insurance-estimate-page .info-row{font-size:12.5px;padding:3px 0;line-height:1.4}
    .insurance-estimate-page .info-row .label{font-size:11.5px;color:#334155;min-width:120px}
    .insurance-estimate-page .info-row .label .en{font-size:9.5px;color:#64748b;line-height:1.2}
    .insurance-estimate-page table{font-size:13px;margin:8px 0;font-variant-numeric:tabular-nums}
    .insurance-estimate-page thead th{font-size:11.5px;padding:8px 5px}
    .insurance-estimate-page thead th .en{font-size:9px;color:#e2e8f0}
    .insurance-estimate-page tbody td{padding:9px 5px;border-bottom-color:#dbe3eb;color:#17243b}
    .insurance-estimate-page tbody td[style*="color:"]{color:#334155!important}
    .insurance-estimate-page .totals-box{width:300px;border-color:#cbd5e1}
    .insurance-estimate-page .totals-row{font-size:12.5px;padding:8px 13px}
    .insurance-estimate-page .totals-row .bi .en{font-size:10px;color:#475569}
    .insurance-estimate-page .totals-row.total{background:#1e3a8a;font-size:15px;min-height:51px}
    .insurance-estimate-page .totals-row.total .bi .en{color:#fff;opacity:0.95}
    .insurance-estimate-page .notes-box{font-size:12.5px;color:#1e293b;line-height:1.55;background:#f5f7fa;padding:10px 12px}
    .insurance-estimate-page .notes-box .label-en{font-size:10px;color:#475569}
    .insurance-estimate-page .estimate-term{margin-top:4px;display:flex;gap:5px;text-align:start;unicode-bidi:plaintext}
    .insurance-estimate-page .estimate-term .estimate-bullet{flex:none}
    .insurance-estimate-page .estimate-signatures{margin-top:18px;display:flex;justify-content:space-between;gap:12px}
    .insurance-estimate-page .estimate-signer{width:170px;text-align:center;border-top:1px solid #94a3b8;padding-top:6px;font-size:11.5px;color:#334155}
    .insurance-estimate-page .estimate-signer .en{display:block;font-size:9.5px;color:#64748b;font-family:'Inter',sans-serif}
    .insurance-estimate-page .pdf-signature-title,
    .insurance-estimate-page .pdf-stamp-title{font-size:11.5px;color:#1e293b}
    .insurance-estimate-page .pdf-signature-stamp{margin-top:2mm}
    .insurance-estimate-page .footer{font-size:8.5px;color:#475569;margin-top:2mm!important;min-height:0!important}
    .insurance-estimate-page .footer .en{color:#64748b}
    .insurance-estimate-page .watermark{color:rgba(212,165,55,0.025)}
  `;
}

export function getInsuranceEstimateHtml(data: InsuranceEstimateData): string {
  // Claim estimates must not use the editable print-template system. The old
  // default/custom "claim_estimate" template is the deprecated magenta layout
  // and can appear inconsistently when a saved default exists in Supabase.
  // Keep this generator on the stable dedicated estimate layout only.
  const s = getTemplateSettings();
  const customFieldsHtml = data.customFields.filter(f => f.value).map(f => `
    <div class="info-row"><span class="label">${escapeHtml(f.label)}</span><span class="value">${escapeHtml(f.value)}</span></div>
  `).join('');

  const itemsHtml = data.items.filter(i => i.description.trim()).map((item, i) => {
    const line = item.quantity * item.unitPrice;
    const afterDisc = line - (line * item.discount) / 100;
    const lineTotal = afterDisc; // VAT shown separately in totals — never add to line
    return `<tr>
      <td style="text-align:center;color:#888;">${i + 1}</td>
      <td>${escapeHtml(item.description)}</td>
      <td style="text-align:center;">${escapeHtml(item.quantity)}</td>
      <td style="text-align:center;">${omr(item.unitPrice)}</td>
      <td style="text-align:center;color:#666;">${escapeHtml(item.discount)}%</td>
      <td style="text-align:center;color:#666;">${escapeHtml(item.tax)}%</td>
      <td style="text-align:center;font-weight:600;">${omr(lineTotal)}</td>
    </tr>`;
  }).join('');

  const termsHtml = data.customTerms
    ? data.customTerms.split(/\r?\n/).filter(Boolean).map(line =>
      `<div class="estimate-term" dir="auto"><span class="estimate-bullet">•</span><span>${escapeHtml(line)}</span></div>`
    ).join('')
    : [
      'هذا التقدير ساري المفعول لمدة 30 يوماً من تاريخ الإصدار. / This estimate is valid for 30 days.',
      'قد تتغير الأسعار حسب توفر القطع وتاريخ الموافقة. / Prices may change based on parts availability.',
      'يبدأ العمل بعد اعتماد شركة التأمين رسمياً. / Work commences upon official insurance approval.',
    ].map(line => `<div class="estimate-term" dir="auto"><span class="estimate-bullet">•</span><span>${escapeHtml(line)}</span></div>`).join('');

  const body = `<div class="page insurance-estimate-page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'تقدير تكلفة إصلاح', 'REPAIR COST ESTIMATE', data.number, data.issueDate, 'background:linear-gradient(135deg,#1e3a8a,#1e40af);')}

    ${sectionTitle('بيانات شركة التأمين', 'Insurance Company Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('شركة التأمين:', 'Insurance Company')}<span class="value">${escapeHtml(data.insuranceCompany)}${data.insuranceBranchCity ? ` — ${escapeHtml(data.insuranceBranchCity)}` : ''}</span></div>
      <div class="info-row">${lbl('رقم المطالبة:', 'Claim No.')}<span class="value" style="font-family:'Inter',sans-serif;direction:ltr;text-align:right;">${escapeHtml(data.claimNumber)}</span></div>
      ${data.insuranceCommercialRegistration ? `<div class="info-row">${lbl('السجل التجاري:', 'CR No.')}<span class="value" style="font-family:'Inter',sans-serif;direction:ltr;text-align:right;">${escapeHtml(data.insuranceCommercialRegistration)}</span></div>` : ''}
      ${data.insuranceTaxNumber ? `<div class="info-row">${lbl('الرقم الضريبي:', 'VAT No.')}<span class="value" style="font-family:'Inter',sans-serif;direction:ltr;text-align:right;">${escapeHtml(data.insuranceTaxNumber)}</span></div>` : ''}
      ${data.insurancePoBox ? `<div class="info-row">${lbl('ص.ب / الرمز البريدي:', 'P.O. Box')}<span class="value" style="font-family:'Inter',sans-serif;direction:ltr;text-align:right;">${escapeHtml(data.insurancePoBox)}</span></div>` : ''}
      ${data.insuranceAddress ? `<div class="info-row">${lbl('العنوان:', 'Address')}<span class="value">${escapeHtml(data.insuranceAddress)}</span></div>` : ''}
      ${data.insurancePhone ? `<div class="info-row">${lbl('الهاتف:', 'Phone')}<span class="value" style="direction:ltr;text-align:right;">${escapeHtml(data.insurancePhone)}</span></div>` : ''}
      ${data.policyNumber ? `<div class="info-row">${lbl('رقم البوليصة:', 'Policy No.')}<span class="value" style="font-family:'Inter',sans-serif;direction:ltr;text-align:right;">${escapeHtml(data.policyNumber)}</span></div>` : ''}
      ${data.incidentDate ? `<div class="info-row">${lbl('تاريخ التقدير:', 'Incident Date')}<span class="value">${escapeHtml(data.incidentDate)}</span></div>` : ''}
    </div>

    ${sectionTitle('بيانات المؤمَّن له والمركبة', 'Insured & Vehicle Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('اسم المؤمَّن له:', 'Insured Name')}<span class="value">${escapeHtml(data.customerName)}</span></div>
      ${data.vehicleInfo ? `<div class="info-row">${lbl('السيارة:', 'Vehicle')}<span class="value">${escapeHtml(data.vehicleInfo)}</span></div>` : ''}
      ${data.vehiclePlate ? `<div class="info-row">${lbl('رقم اللوحة:', 'Plate No.')}<span class="value">${escapeHtml(data.vehiclePlate)}</span></div>` : ''}
      ${customFieldsHtml}
    </div>

    ${data.incidentDescription ? `<div class="notes-box"><span class="label-en">Incident Description</span><strong>وصف الحادث:</strong> ${escapeHtml(data.incidentDescription)}</div>` : ''}

    ${sectionTitle('تفاصيل الإصلاحات وقطع الغيار المطلوبة', 'Repair & Parts Breakdown')}
    <table><thead><tr>
      ${th('#', 'No.', 'width:36px;text-align:center;')}
      ${th('الوصف', 'Description')}
      ${th('الكمية', 'Qty', 'width:55px;text-align:center;')}
      ${th('السعر', 'Price', 'width:115px;text-align:center;')}
      ${th('خصم', 'Disc', 'width:50px;text-align:center;')}
      ${th('ضريبة', 'Tax', 'width:55px;text-align:center;')}
      ${th('الإجمالي', 'Total', 'width:130px;text-align:center;')}
    </tr></thead><tbody>${itemsHtml}</tbody></table>

    <div class="totals-box">
      <div class="totals-row"><span>${bi('المجموع الفرعي', 'Subtotal')}</span><span class="amount">${omr(data.subtotal)}</span></div>
      ${data.discountTotal > 0 ? `<div class="totals-row"><span>${bi('الخصم', 'Discount')}</span><span class="amount" style="color:#c33">- ${omr(data.discountTotal)}</span></div>` : ''}
      <div class="totals-row"><span>${bi('الضريبة', 'VAT')}</span><span class="amount">${omr(data.taxTotal)}</span></div>
      <div class="totals-row total"><span>${bi('إجمالي التقدير', 'Estimated Total')}</span><span class="amount">${omr(data.total)}</span></div>
    </div>

    <div class="notes-box">
      <span class="label-en">Estimate Terms</span>
      <strong>شروط التقدير:</strong>
      ${termsHtml}
      ${data.notes ? `<br/><br/><strong>ملاحظات إضافية:</strong> ${escapeHtml(data.notes)}` : ''}
    </div>

    <div class="estimate-signatures">
      <div class="estimate-signer">المُقدِّر / الفاحص<span class="en">Estimator</span></div>
      <div class="estimate-signer">مدير الورشة<span class="en">Workshop Manager</span></div>
      <div class="estimate-signer">مندوب شركة التأمين<span class="en">Insurance Representative</span></div>
    </div>

    ${stampSignatureHtml(s, "quote")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Insurance Estimate ${data.number}`, getBaseStyles(s) + getInsuranceEstimateStyles(), body);
}

// ===== PAYMENT VOUCHER (سند صرف) =====
export interface PaymentVoucherData {
  voucherNumber: string;
  date: string;
  amount: number;
  categoryName: string;
  cashboxName: string;
  paymentMethod: string;
  beneficiary?: string;
  description?: string;
  photo?: string | null;
}

export function getPaymentVoucherHtml(data: PaymentVoucherData): string {
  const custom = tryCustomTemplate("payment_voucher", { ...data, ...getTemplateSettings() }, `Payment Voucher ${data.voucherNumber}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'سند صرف', 'PAYMENT VOUCHER', data.voucherNumber, data.date, 'background:linear-gradient(135deg,#dc2626,#991b1b);')}

    ${sectionTitle('بيانات السند', 'Voucher Information')}
    <div class="info-grid">
      <div class="info-row">${lbl('المستفيد:', 'Beneficiary')}<span class="value">${escapeHtml(data.beneficiary || '-')}</span></div>
      <div class="info-row">${lbl('التصنيف:', 'Category')}<span class="value">${escapeHtml(data.categoryName)}</span></div>
      <div class="info-row">${lbl('الخزينة:', 'Cashbox')}<span class="value">${escapeHtml(data.cashboxName)}</span></div>
      <div class="info-row">${lbl('طريقة الدفع:', 'Payment Method')}<span class="value">${escapeHtml(data.paymentMethod)}</span></div>
      <div class="info-row">${lbl('التاريخ:', 'Date')}<span class="value">${escapeHtml(data.date)}</span></div>
    </div>

    <div class="totals-box" style="width:100%;margin-top:20px;">
      <div class="totals-row total"><span>${bi('المبلغ المصروف', 'Amount Paid')}</span><span class="amount">${omr(data.amount)}</span></div>
    </div>

    ${data.description ? `<div class="notes-box"><span class="label-en">Description</span><strong>البيان:</strong> ${escapeHtml(data.description)}</div>` : ''}

    ${data.photo ? `
      ${sectionTitle('صورة الإيصال', 'Receipt Photo')}
      <div style="text-align:center;margin:15px 0;">
        <img src="${safePdfImageSrc(data.photo)}" alt="receipt" style="max-width:100%;max-height:400px;border:1px solid #ddd;border-radius:8px;" />
      </div>
    ` : ''}

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المستلم<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Recipient</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المحاسب<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Accountant</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المدير المعتمد<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Authorized Manager</span></div></div>
    </div>

    ${stampSignatureHtml(s, "voucher")}
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Payment Voucher ${data.voucherNumber}`, getBaseStyles(s), body);
}

// ===== STAGE PHOTOS ALBUM =====
export interface StagePhotosAlbumData {
  vehiclePlate: string;
  vehicleType?: string;
  owner?: string;
  groups: {
    orderId: string;
    orderDate: string;
    serviceType?: string;
    photos: { phase: string; phaseLabel: string; dataUrl: string; caption?: string; uploadedAt?: string }[];
  }[];
}

export function getStagePhotosAlbumHtml(data: StagePhotosAlbumData): string {
  const custom = tryCustomTemplate("stage_photos_album", { ...data, ...getTemplateSettings() }, `Stage Photos ${data.vehiclePlate}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const today = new Date().toISOString().split("T")[0];
  const totalPhotos = data.groups.reduce((sum, g) => sum + g.photos.length, 0);

  const groupsHtml = data.groups.map((g) => {
    const photosHtml = g.photos.map((p, i) => `
      <div style="break-inside:avoid;border:1px solid #e5e5e5;border-radius:6px;overflow:hidden;background:#fafafa;">
        <div style="aspect-ratio:4/3;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden;">
          <img src="${safePdfImageSrc(p.dataUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />
        </div>
        <div style="padding:5px 7px;font-size:9px;line-height:1.4;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
            <strong style="color:${safePdfColor(s.primaryColor)};">${escapeHtml(p.phaseLabel)}</strong>
            <span style="color:#999;font-family:'Inter',sans-serif;">#${i + 1}</span>
          </div>
          ${p.caption ? `<div style="color:#666;margin-top:2px;font-size:8.5px;">${escapeHtml(p.caption)}</div>` : ''}
          ${p.uploadedAt ? `<div style="color:#bbb;font-family:'Inter',sans-serif;font-size:8px;margin-top:1px;direction:ltr;text-align:right;">${new Date(p.uploadedAt).toLocaleString()}</div>` : ''}
        </div>
      </div>
    `).join('');

    return `
      <div style="margin-top:14px;break-inside:avoid;">
        <div style="display:flex;justify-content:space-between;align-items:center;background:linear-gradient(135deg,${safePdfColor(s.primaryColor)},${adjustColor(s.primaryColor,-15)});color:white;padding:7px 12px;border-radius:6px;margin-bottom:8px;font-size:11px;">
          <div>
            <strong style="font-family:'Inter',sans-serif;letter-spacing:0.3px;">${escapeHtml(g.orderId)}</strong>
            ${g.serviceType ? ` <span style="opacity:0.85;font-size:10px;">• ${escapeHtml(g.serviceType)}</span>` : ''}
          </div>
          <div style="font-size:10px;opacity:0.9;font-family:'Inter',sans-serif;direction:ltr;">${escapeHtml(g.orderDate)} • ${escapeHtml(g.photos.length)} photos</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
          ${photosHtml}
        </div>
      </div>
    `;
  }).join('');

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, "ألبوم صور المراحل", "STAGE PHOTOS ALBUM", data.vehiclePlate, today)}

    <div style="background:#f8f9fa;border-radius:8px;padding:10px 14px;margin-bottom:14px;display:grid;grid-template-columns:repeat(3,1fr);gap:10px;font-size:11px;">
      <div><span style="color:#888;">السيارة / Vehicle:</span> <strong>${escapeHtml(data.vehicleType || data.vehiclePlate)}</strong></div>
      <div><span style="color:#888;">المالك / Owner:</span> <strong>${escapeHtml(data.owner || '-')}</strong></div>
      <div><span style="color:#888;">إجمالي الصور / Total:</span> <strong>${totalPhotos}</strong> (${escapeHtml(data.groups.length)} ${data.groups.length === 1 ? 'order' : 'orders'})</div>
    </div>

    ${data.groups.length === 0
      ? `<div style="text-align:center;padding:60px;color:#999;font-size:12px;">لا توجد صور مراحل / No stage photos available</div>`
      : groupsHtml}

    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Stage Photos ${data.vehiclePlate}`, getBaseStyles(s), body);
}

// ===== NEEDED PARTS (طلب قطع غيار) =====
export interface NeededPartsRequestData {
  requestNumber: string;
  date: string;
  rows: Array<{
    workOrderId: string;
    customer: string;
    vehicle: string;
    plate: string;
    vin?: string;
    vehicleType?: string;
    year?: string;
    parts: Array<{ name: string; quantity: number; notes?: string; fulfilled?: boolean }>;
  }>;
}

export function getNeededPartsRequestHtml(data: NeededPartsRequestData): string {
  const custom = tryCustomTemplate("needed_parts_request", { ...data, ...getTemplateSettings() }, `Parts Request ${data.requestNumber}`);
  if (custom) return custom;
  const s = getTemplateSettings();
  const groupsHtml = data.rows.map((r) => {
    const partsRows = r.parts.map((p, i) => `
      <tr style="${p.fulfilled ? 'opacity:0.5;text-decoration:line-through;' : ''}">
        <td style="text-align:center;color:#888;width:36px;">${i + 1}</td>
        <td>${escapeHtml(p.name || '-')}</td>
        <td style="text-align:center;width:70px;font-weight:bold;">${escapeHtml(p.quantity)}</td>
        <td style="color:#666;font-size:10.5px;">${escapeHtml(p.notes || '')}</td>
        <td style="text-align:center;width:60px;">${p.fulfilled ? '✓' : '—'}</td>
      </tr>
    `).join('');
    return `
      <div style="margin-bottom:18px;border:1px solid #e5e5e5;border-radius:8px;overflow:hidden;">
        <div style="background:#f8f9fa;padding:8px 12px;border-bottom:1px solid #e5e5e5;display:grid;grid-template-columns:repeat(2,1fr);gap:6px 14px;font-size:11px;">
          <div><strong>أمر العمل / WO:</strong> <span style="font-family:monospace;color:#0070f3;">${escapeHtml(r.workOrderId)}</span></div>
          <div><strong>العميل / Customer:</strong> ${escapeHtml(r.customer)}</div>
          <div><strong>النوع / Make-Model:</strong> ${escapeHtml(r.vehicleType || r.vehicle || '-')}${r.year ? ` — ${escapeHtml(r.year)}` : ''}</div>
          <div><strong>اللوحة / Plate:</strong> <span style="font-family:monospace;">${escapeHtml(r.plate)}</span></div>
          <div style="grid-column:1 / -1;"><strong>رقم الهيكل / VIN:</strong> <span style="font-family:monospace;letter-spacing:0.5px;">${escapeHtml(r.vin || '-')}</span></div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:11px;">
          <thead>
            <tr style="background:#fafafa;border-bottom:1px solid #eee;">
              ${th('#', '#', 'text-align:center;')}
              ${th('اسم القطعة', 'Part Name')}
              ${th('الكمية', 'Qty', 'text-align:center;')}
              ${th('ملاحظات', 'Notes')}
              ${th('مؤمّنة', 'Done', 'text-align:center;')}
            </tr>
          </thead>
          <tbody>${partsRows}</tbody>
        </table>
      </div>
    `;
  }).join('');

  const totalParts = data.rows.reduce((sum, r) => sum + r.parts.reduce((s2, p) => s2 + (p.quantity || 0), 0), 0);
  const totalLines = data.rows.reduce((sum, r) => sum + r.parts.length, 0);

  const body = `<div class="page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'طلب قطع غيار', 'PARTS REQUEST', data.requestNumber, data.date)}

    ${sectionTitle('السيارات التي تحتاج قطع غيار', 'Vehicles Awaiting Parts')}
    ${data.rows.length === 0
      ? `<div style="text-align:center;padding:40px;color:#999;font-size:12px;">لا توجد قطع مطلوبة</div>`
      : groupsHtml}

    <div style="margin-top:14px;padding:10px 14px;background:#f0f7ff;border:1px solid #cfe3ff;border-radius:8px;font-size:11.5px;display:flex;justify-content:space-between;">
      <span><strong>عدد السيارات:</strong> ${escapeHtml(data.rows.length)}</span>
      <span><strong>عدد البنود:</strong> ${totalLines}</span>
      <span><strong>إجمالي القطع:</strong> ${totalParts}</span>
    </div>

    <div style="margin-top:50px;display:flex;justify-content:space-between;">
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">طالب الطلب<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Requested By</span></div></div>
      <div style="text-align:center;width:200px;"><div style="border-top:1px solid #ccc;padding-top:6px;font-size:10.5px;color:#888;">المورد / المسؤول<span style="display:block;font-size:9px;color:#bbb;font-family:'Inter',sans-serif;">Supplier / Manager</span></div></div>
    </div>
    ${footerHtml(s)}
  </div>`;
  return wrapHtml(`Parts Request ${data.requestNumber}`, getBaseStyles(s), body);
}

// ===== INSURANCE TAX INVOICE (فاتورة ضريبية رسمية لشركة التأمين مع QR) =====
export interface InsuranceTaxInvoiceData extends InsuranceEstimateData {
  invoiceNumber: string;          // رقم الفاتورة الرسمي
  qrDataUrl?: string;             // Data-URL لرمز ZATCA TLV
  paymentDueDate?: string;        // تاريخ استحقاق السداد
  lpoNumber?: string;             // رقم أمر الشراء الصادر من شركة التأمين (LPO)
  /** Share the visual layout without mixing cash and insurance accounting. */
  recipientKind?: "insurance" | "customer";
  recipientReference?: string;
  recipientPhone?: string;
}

export interface CashInvoiceInsuranceStyleData extends AdvancedDocData {
  invoiceNumber: string;
  qrDataUrl?: string;
  paymentDueDate?: string;
  referenceNumber?: string;
  customerPhone?: string;
  customerAddress?: string;
  customerTaxNumber?: string;
  customerCommercialRegistration?: string;
  vehiclePlate?: string;
  vehicleInfo?: string;
  vehicleVin?: string;
  vehicleColor?: string;
}

function invoiceRefEscape(value: unknown): string {
  return escapeHtml(toEnglishDigits(String(value ?? "")));
}

function invoiceRefEnglishLine(value: unknown): string {
  const raw = String(value ?? "").replace(/\s+/g, " ").trim();
  const fixed = raw
    .replace(/Al\s*Wafa/gi, "Al Wafa ")
    .replace(/Integrated?/gi, "Integrated ")
    .replace(/Business/gi, "Business ")
    .replace(/Company/gi, "Company ")
    .replace(/LLC/gi, "LLC")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  return invoiceRefEscape(fixed);
}

function invoiceRefEnglishWordSpans(value: unknown): string {
  const words = invoiceRefEnglishLine(value)
    .split(/\s+/)
    .filter(Boolean);
  return words.map((word) => `<span>${word}</span>`).join("");
}

function invoiceRefMoney(value: number): string {
  return (Number(value) || 0).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function invoiceRefCustom(data: InsuranceTaxInvoiceData, labels: string[]): string {
  const fields = Array.isArray(data.customFields) ? data.customFields : [];
  const found = fields.find((f) => labels.some((label) => String(f.label || "").toLowerCase().includes(label.toLowerCase())));
  return found?.value || "";
}

function renderInsuranceTaxInvoiceReference(data: InsuranceTaxInvoiceData): string {
  const s = getTemplateSettings();
  const subtotal = Number(data.subtotal) || 0;
  const vatAmount = Number(data.taxTotal) || Number((subtotal * ((s.vatRate || 5) / 100)).toFixed(3));
  const total = Number(data.total) || Number((subtotal + vatAmount).toFixed(3));
  const vatRate = subtotal > 0 ? Number(((vatAmount / subtotal) * 100).toFixed(3)) : (Number(s.vatRate) || 5);
  const vehicleParts = String(data.vehicleInfo || "").split(" - ");
  const vehicle = vehicleParts[0] || data.vehicleInfo || "—";
  const year = vehicleParts[1] || "";
  const vin = invoiceRefCustom(data, ["vin", "chassis", "هيكل"]) || "—";
  const color = invoiceRefCustom(data, ["color", "لون"]) || "—";
  const billToContact = invoiceRefCustom(data, ["contact", "مسؤول", "employee"]) || data.customerName || "";
  const logo = s.logoUrl ? `<img src="${invoiceRefEscape(s.logoUrl)}" alt="logo"/>` : `<span class="logo-fallback"></span>`;
  const insuranceLogo = invoiceRefCustom(data, ["insurance logo", "logo url"]) || "";
  const insuranceLogoHtml = insuranceLogo ? `<img src="${invoiceRefEscape(insuranceLogo)}" alt="insurance logo"/>` : "—";
  const stamp = s.stampEnabled && s.stampOnInvoice && s.stampUrl
    ? `<img src="${invoiceRefEscape(s.stampUrl)}" alt="stamp"/>`
    : "";
  const signature = s.signatureUrl
    ? `<img src="${invoiceRefEscape(s.signatureUrl)}" alt="signature"/>`
    : "";
  const itemRows = (data.items || []).filter((item) => String(item.description || "").trim()).map((item, index) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.unitPrice) || 0;
    const line = Number((qty * rate).toFixed(3));
    return `<tr>
      <td class="c mono">${index + 1}</td>
      <td class="desc">${invoiceRefEscape(item.description)}<small>${invoiceRefEscape(data.claimNumber)}</small></td>
      <td class="c mono">${invoiceRefMoney(qty)}</td>
      <td class="l mono">${invoiceRefMoney(rate)}</td>
      <td class="l mono">${invoiceRefMoney(line)}</td>
    </tr>`;
  }).join("") || `<tr>
      <td class="c mono">1</td>
      <td class="desc">إصلاح أضرار المركبة - مطالبة<small>${invoiceRefEscape(data.claimNumber)}</small></td>
      <td class="c mono">1.000</td>
      <td class="l mono">${invoiceRefMoney(subtotal)}</td>
      <td class="l mono">${invoiceRefMoney(subtotal)}</td>
    </tr>`;
  const styles = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;600;700;800&family=Inter:wght@400;500;600;700;800&display=swap');
    *{box-sizing:border-box} html,body{margin:0;padding:0;background:#fff;color:#10213c}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;font-size:11px}
    .page{width:210mm;min-height:297mm;margin:0 auto;padding:12mm 12mm 15mm;background:#fff;position:relative;overflow:visible}
    .mono,.money{font-family:'Inter','Noto Sans Arabic',sans-serif;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}
    .top{display:grid;grid-template-columns:64mm 1fr;gap:18mm;align-items:start;direction:ltr}.invoice-card{width:54mm;background:#0f243e;color:#fff;border-radius:3px;text-align:center;padding:7mm 5mm 4mm;box-shadow:0 2px 5px rgba(15,36,62,.18)}
    .invoice-card .ar{font-size:13px;font-weight:700;margin-bottom:2mm}.invoice-card .en{font-family:'Inter',sans-serif;font-size:10px;font-weight:700;letter-spacing:.5px;margin-bottom:2mm}.invoice-card .no{font-family:'Inter',sans-serif;font-size:25px;font-weight:800;line-height:1}
    .invoice-date{width:54mm;text-align:center;margin-top:4mm;color:#53657f;font-family:'Inter',sans-serif;font-size:12px}
    .company{display:flex;align-items:flex-start;justify-content:flex-end;gap:8mm;text-align:right;padding-top:1mm;direction:rtl}.company-text h1{font-size:20px;line-height:1.25;margin:0 0 1mm;font-weight:800;color:#10213c}.company-text .en{font-family:'Inter',sans-serif;font-size:13px;font-weight:700;margin-bottom:5mm}.company-text .meta{font-family:'Inter','Noto Sans Arabic',sans-serif;color:#52647f;font-size:11px;line-height:1.7}
    .logo-box{width:26mm;height:32mm;display:flex;align-items:flex-start;justify-content:center;border-inline-start:1px solid #cdd6e3;padding-inline-start:5mm}.logo-box img{max-width:23mm;max-height:30mm;object-fit:contain}.logo-fallback{width:20mm;height:25mm;background:#0f243e;border:2px solid #d9a11e;clip-path:polygon(50% 0,95% 45%,50% 100%,5% 45%)}
    .rule{height:1px;background:#d8dee8;margin:10mm 0 4.5mm}.claim-box{border:1px solid #cfd8e6;border-radius:2px;min-height:19mm;display:grid;grid-template-columns:1fr 1fr;align-items:center;padding:3mm 5mm;margin-bottom:4mm;direction:ltr}.claim-box .claim{text-align:left;direction:ltr}
    .label{font-family:'Inter','Noto Sans Arabic',sans-serif;text-transform:uppercase;font-size:9px;color:#475b76;font-weight:800;letter-spacing:.25px;margin-bottom:2mm}.big-val{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:15px;font-weight:800;color:#10213c}
    .insurance-side{display:flex;align-items:center;justify-content:flex-end;gap:4mm;text-align:center;direction:rtl}.insurance-logo{width:18mm;height:18mm;border:1px solid #d8dee8;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#fff;overflow:hidden;color:#0f766e;font-weight:800}.insurance-logo img{max-width:16mm;max-height:16mm;object-fit:contain}
    .vehicle-box{border:1px solid #cfd8e6;border-radius:2px;display:grid;grid-template-columns:1fr 1fr 38mm;min-height:25mm;overflow:hidden;margin-bottom:3mm;direction:ltr;break-inside:avoid;page-break-inside:avoid}.vehicle-cell{padding:4.5mm 4mm 3mm;text-align:center}.vehicle-cell.color{text-align:left}.vehicle-cell .v{font-size:13px;font-weight:800;color:#10213c}.vehicle-cell .sub{font-family:'Inter',sans-serif;font-size:9px;color:#61728a;margin-top:2mm}
    .plate-box{background:#0f243e;color:#fff;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:5mm}.plate-no{border:1px solid rgba(255,255,255,.8);min-width:22mm;text-align:center;padding:4mm 5mm;font-family:'Inter',sans-serif;font-size:19px;font-weight:800;margin-bottom:3mm}.plate-label{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:9px;font-weight:800;color:#fff}
    .bill-row{border-top:1px solid #d8dee8;border-bottom:1px solid #d8dee8;display:grid;grid-template-columns:1fr 1fr 1fr 1.25fr;gap:7mm;padding:5mm 0;margin:4mm 0 5mm;text-align:center;direction:ltr}.bill-row .cell:last-child{text-align:right}.bill-row .v{font-size:12px;font-weight:800;color:#10213c}.bill-row .sub{font-size:9px;color:#64748b;margin-top:1.5mm}
    table.items{width:100%;border-collapse:collapse;margin-top:1mm;font-size:11px}.items thead th{border-bottom:1px solid #d8dee8;padding:0 3mm 3mm;color:#475b76;font-family:'Inter','Noto Sans Arabic',sans-serif;font-weight:800;text-align:right}.items thead th.c,.items tbody td.c{text-align:center}.items thead th.l,.items tbody td.l{text-align:left}.items tbody td{padding:7mm 3mm;border-bottom:1px solid #e3e8f0;vertical-align:top;color:#10213c}.items .desc{font-size:13px;font-weight:800;line-height:1.7}.items .desc small{display:block;font-family:'Inter',sans-serif;font-size:11px;margin-top:1mm}
    .summary-box{border:1px solid #cfd8e6;border-radius:2px;margin-top:4mm;display:grid;grid-template-columns:1fr 43mm;gap:7mm;padding:3mm 5mm;align-items:center;direction:ltr;break-inside:avoid;page-break-inside:avoid}.total-line{display:grid;grid-template-columns:24mm 1fr 26mm;gap:3mm;align-items:center;padding:1.5mm 0;color:#31445f}.total-line .cur{font-family:'Inter',sans-serif;font-size:9px;font-weight:700}.total-line .lbl{text-align:right;font-weight:700;color:#475b76}.total-line .amount{font-family:'Inter',sans-serif;text-align:left;font-weight:800;color:#10213c}.payable{margin-top:2mm;background:#0f243e;color:#fff;border-radius:2px;display:grid;grid-template-columns:1fr 36mm;align-items:center;padding:4mm 6mm}.payable .p-label{text-align:right;font-size:13px;font-weight:800}.payable .p-label span{display:block;font-family:'Inter',sans-serif;font-size:9px;margin-top:1mm;font-weight:700}.payable .p-amount{font-family:'Inter',sans-serif;font-size:22px;font-weight:800;text-align:left}.payable .cur-small{font-size:8px;font-weight:500;margin-top:1mm}
    .qr-box{text-align:center;justify-self:end}.qr-frame{border:1px solid #cfd8e6;padding:3mm;background:#fff;width:39mm;height:39mm;display:flex;align-items:center;justify-content:center}.qr-frame img{width:33mm;height:33mm;object-fit:contain}.qr-caption{font-family:'Inter',sans-serif;color:#66758d;margin-top:2mm;font-size:10px}
    .signatures{display:grid;grid-template-columns:1fr 1.3fr;gap:12mm;align-items:end;margin:6mm 9mm 0;direction:ltr;break-inside:avoid;page-break-inside:avoid}.sig-title,.stamp-title{font-size:10.5px;font-weight:800;color:#263b57;margin-bottom:2mm}.signature-line{height:19mm;display:flex;align-items:end}.signature-line:after{content:"";display:block;width:48mm;border-bottom:1px solid #10213c}.signature-line img{max-height:16mm;max-width:48mm;object-fit:contain}.stamp-placeholder{border:1px dashed #cbd5e1;border-radius:4px;height:19mm;display:flex;align-items:center;justify-content:center;color:#64748b;font-weight:700;text-align:center;font-size:9.5px;padding:2mm;background:#fff}.stamp-placeholder img{max-height:17mm;max-width:62mm;object-fit:contain}
    .legal{text-align:center;color:#42536c;font-size:9px;line-height:1.45;margin:5mm 8mm 0;break-inside:avoid;page-break-inside:avoid}.footer{position:static!important;margin-top:4mm;border-top:2px solid #d9a11e;text-align:center;color:#53657f;font-size:9px;padding-top:2mm;font-family:'Inter','Noto Sans Arabic',sans-serif;break-inside:avoid;page-break-inside:avoid}@media print{body{background:#fff}.page{margin:0;box-shadow:none;overflow:visible}.footer{position:static!important}}
  `;
  const body = `<div class="page">
    <div class="top"><div><div class="invoice-card"><div class="ar">فاتورة ضريبية</div><div class="en">TAX INVOICE</div><div class="no">${invoiceRefEscape(data.invoiceNumber)}</div></div><div class="invoice-date">${invoiceRefEscape(data.issueDate)}</div></div>
    <div class="company"><div class="company-text"><h1>${invoiceRefEscape(s.companyName)}</h1><div class="en">${invoiceRefEscape(s.companyNameEn)}</div><div class="meta">CR: ${invoiceRefEscape(s.commercialReg)} : السجل التجاري<br/>VAT: ${invoiceRefEscape(s.vatNumber)} : الرقم الضريبي<br/>${invoiceRefEscape(s.email)} • ${invoiceRefEscape(s.phone)}<br/>${invoiceRefEscape(s.address)}</div></div><div class="logo-box">${logo}</div></div></div>
    <div class="rule"></div>
    <div class="claim-box"><div class="claim"><div class="label"># CLAIM</div><div class="big-val">${invoiceRefEscape(data.claimNumber)}</div></div><div class="insurance-side"><div><div class="label">INSURANCE PROVIDER / شركة التأمين</div><div class="big-val">${invoiceRefEscape(data.insuranceCompany)}</div></div><div class="insurance-logo">${insuranceLogoHtml}</div></div></div>
    <div class="vehicle-box"><div class="vehicle-cell color"><div class="label">اللون / COLOR</div><div class="v">${invoiceRefEscape(color)}</div><div class="sub">${invoiceRefEscape(data.lpoNumber || "—")}</div></div><div class="vehicle-cell"><div class="label">المركبة / VEHICLE</div><div class="v">${invoiceRefEscape([vehicle, year].filter(Boolean).join(" - ") || "—")}</div><div class="sub">VIN / رقم الهيكل</div><div class="v mono" style="font-size:12px">${invoiceRefEscape(vin)}</div></div><div class="plate-box"><div class="plate-no">${invoiceRefEscape(data.vehiclePlate || "—")}</div><div class="plate-label">PLATE / رقم اللوحة</div></div></div>
    <div class="bill-row"><div class="cell"><div class="label">تاريخ الاستحقاق / تاريخ الحقاق</div><div class="label">DUE DATE</div><div class="v mono">${invoiceRefEscape(data.paymentDueDate || data.dueDate || "—")}</div></div><div class="cell"><div class="label">الرقم التجاري</div><div class="label">COMMERCIAL ID</div><div class="v mono">${invoiceRefEscape(data.insuranceCommercialRegistration || "—")}</div></div><div class="cell"><div class="label">الرقم الضريبي</div><div class="label">VAT REG / VAT</div><div class="v mono">${invoiceRefEscape(data.insuranceTaxNumber || "—")}</div></div><div class="cell"><div class="label">إلى / BILL TO</div><div class="v">${invoiceRefEscape(data.insuranceCompany)}</div>${billToContact ? `<div class="sub">${invoiceRefEscape(billToContact)}</div>` : ""}</div></div>
    <table class="items"><thead><tr><th class="c">#</th><th>الوصف / DESCRIPTION</th><th class="c">الكمية / QTY</th><th class="l">الوحدة / RATE</th><th class="l">الإجمالي / TOTAL</th></tr></thead><tbody>${itemRows}</tbody></table>
    <div class="summary-box"><div class="totals"><div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(subtotal)}</span><span class="lbl">Subtotal / المجموع الفرعي</span></div><div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(vatAmount)}</span><span class="lbl">VAT ${invoiceRefMoney(vatRate).replace(".000", "")}% / ضريبة القيمة المضافة</span></div><div class="payable"><div class="p-amount">${invoiceRefMoney(total)}<div class="cur-small">OMR / ريال عماني</div></div><div class="p-label">الإجمالي المستحق<span>TOTAL PAYABLE</span></div></div></div><div class="qr-box"><div class="qr-frame">${data.qrDataUrl ? `<img src="${invoiceRefEscape(data.qrDataUrl)}" alt="QR"/>` : "QR"}</div><div class="qr-caption">ZATCA TLV QR</div></div></div>
    <div class="signatures"><div><div class="sig-title">التوقيع / SIGNATURE</div><div class="signature-line">${signature}</div></div><div><div class="stamp-title">ختم الشركة / COMPANY STAMP</div><div class="stamp-placeholder">${stamp}</div></div></div>
    <div class="footer">${invoiceRefEscape(s.companyNameEn)} • © ${new Date().getFullYear()} • ${invoiceRefEscape(s.companyName)}</div>
  </div>`;
  return wrapHtml(`Tax Invoice ${data.invoiceNumber}`, styles, body);
}

function renderInsuranceTaxInvoiceReferenceClean(data: InsuranceTaxInvoiceData): string {
  const s = getTemplateSettings();
  const total = Number(data.total || 0);
  const subtotal = Number(data.subtotal || 0);
  const vatAmount = Number(data.taxTotal ?? Math.max(0, total - subtotal));
  const vatRate = subtotal > 0 ? (vatAmount / subtotal) * 100 : 5;
  const custom = {
    vin: invoiceRefCustom(data, ["vin", "chassis", "رقم الهيكل"]),
    color: invoiceRefCustom(data, ["color", "اللون"]),
    billToContact: invoiceRefCustom(data, ["contact", "مسؤول", "employee"]),
    insuranceLogoUrl: invoiceRefCustom(data, ["insurance logo", "logo url"]),
  };
  const [vehicleRaw = "", yearRaw = ""] = String(data.vehicleInfo || "").split(" - ");
  const vehicle = vehicleRaw || "—";
  const year = yearRaw || "";
  const vin = custom.vin || "—";
  const color = custom.color || "—";
  const billToContact = custom.billToContact || "";
  const logo = s.logoUrl ? `<img src="${invoiceRefEscape(s.logoUrl)}" alt="Logo"/>` : `<span class="logo-fallback"></span>`;
  const insuranceLogoHtml = custom.insuranceLogoUrl
    ? `<img src="${invoiceRefEscape(String(custom.insuranceLogoUrl))}" alt="Insurance"/>`
    : invoiceRefEscape(String(data.insuranceCompany || "INS").slice(0, 3).toUpperCase());
  const signature = s.signatureUrl ? `<img src="${invoiceRefEscape(s.signatureUrl)}" alt="Signature"/>` : "";
  const stamp = s.stampEnabled && s.stampOnInvoice && s.stampUrl
    ? `<img src="${invoiceRefEscape(s.stampUrl)}" alt="Stamp"/>`
    : "";
  const itemDescription = `إصلاح أضرار المركبة - مطالبة<br/><small>${invoiceRefEscape(data.claimNumber)}</small>`;
  const itemRows = `<tr><td class="c">1</td><td><div class="desc">${itemDescription}</div></td><td class="c mono">1.000</td><td class="l money">${invoiceRefMoney(subtotal)}</td><td class="l money">${invoiceRefMoney(subtotal)}</td></tr>`;
  const styles = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;600;700;800&family=Inter:wght@400;500;600;700;800&display=swap');
    *{box-sizing:border-box} html,body{margin:0;padding:0;background:#fff;color:#10213c}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;font-size:11px}
    .page{width:210mm;min-height:297mm;margin:0 auto;padding:12mm 12mm 15mm;background:#fff;position:relative;overflow:visible}
    .mono,.money{font-family:'Inter','Noto Sans Arabic',sans-serif;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}
    .top{display:grid;grid-template-columns:64mm 1fr;gap:18mm;align-items:start;direction:ltr}.invoice-card{width:54mm;background:#0f243e;color:#fff;border-radius:3px;text-align:center;padding:7mm 5mm 4mm;box-shadow:0 2px 5px rgba(15,36,62,.18)}
    .invoice-card .ar{font-size:13px;font-weight:700;margin-bottom:2mm}.invoice-card .en{font-family:'Inter',sans-serif;font-size:10px;font-weight:700;letter-spacing:.5px;margin-bottom:2mm}.invoice-card .no{font-family:'Inter',sans-serif;font-size:25px;font-weight:800;line-height:1}
    .invoice-date{width:54mm;text-align:center;margin-top:4mm;color:#53657f;font-family:'Inter',sans-serif;font-size:12px}
    .company{display:flex;align-items:flex-start;justify-content:flex-end;gap:8mm;text-align:right;padding-top:1mm;direction:rtl}.company-text h1{font-size:20px;line-height:1.25;margin:0 0 1mm;font-weight:800;color:#10213c}.company-text .en{font-family:'Inter',sans-serif;font-size:13px;font-weight:700;margin-bottom:5mm}.company-text .meta{font-family:'Inter','Noto Sans Arabic',sans-serif;color:#52647f;font-size:11px;line-height:1.7}
    .logo-box{width:26mm;height:32mm;display:flex;align-items:flex-start;justify-content:center;border-inline-start:1px solid #cdd6e3;padding-inline-start:5mm}.logo-box img{max-width:23mm;max-height:30mm;object-fit:contain}.logo-fallback{width:20mm;height:25mm;background:#0f243e;border:2px solid #d9a11e;clip-path:polygon(50% 0,95% 45%,50% 100%,5% 45%)}
    .rule{height:1px;background:#d8dee8;margin:10mm 0 4.5mm}.claim-box{border:1px solid #cfd8e6;border-radius:2px;min-height:19mm;display:grid;grid-template-columns:1fr 1fr;align-items:center;padding:3mm 5mm;margin-bottom:4mm;direction:ltr}.claim-box .claim{text-align:left;direction:ltr}
    .label{font-family:'Inter','Noto Sans Arabic',sans-serif;text-transform:uppercase;font-size:9px;color:#475b76;font-weight:800;letter-spacing:.25px;margin-bottom:2mm}.big-val{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:15px;font-weight:800;color:#10213c}
    .insurance-side{display:flex;align-items:center;justify-content:flex-end;gap:4mm;text-align:center;direction:rtl}.insurance-logo{width:18mm;height:18mm;border:1px solid #d8dee8;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#fff;overflow:hidden;color:#0f766e;font-weight:800}.insurance-logo img{max-width:16mm;max-height:16mm;object-fit:contain}
    .vehicle-box{border:1px solid #cfd8e6;border-radius:2px;display:grid;grid-template-columns:1fr 1fr 38mm;min-height:25mm;overflow:hidden;margin-bottom:3mm;direction:ltr;break-inside:avoid;page-break-inside:avoid}.vehicle-cell{padding:4.5mm 4mm 3mm;text-align:center}.vehicle-cell.color{text-align:left}.vehicle-cell .v{font-size:13px;font-weight:800;color:#10213c}.vehicle-cell .sub{font-family:'Inter',sans-serif;font-size:9px;color:#61728a;margin-top:2mm}
    .plate-box{background:#0f243e;color:#fff;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:5mm}.plate-no{border:1px solid rgba(255,255,255,.8);min-width:22mm;text-align:center;padding:4mm 5mm;font-family:'Inter',sans-serif;font-size:19px;font-weight:800;margin-bottom:3mm}.plate-label{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:9px;font-weight:800;color:#fff}
    .bill-row{border-top:1px solid #d8dee8;border-bottom:1px solid #d8dee8;display:grid;grid-template-columns:1fr 1fr 1fr 1.25fr;gap:7mm;padding:5mm 0;margin:4mm 0 5mm;text-align:center;direction:ltr}.bill-row .cell:last-child{text-align:right}.bill-row .v{font-size:12px;font-weight:800;color:#10213c}.bill-row .sub{font-size:9px;color:#64748b;margin-top:1.5mm}
    table.items{width:100%;border-collapse:collapse;margin-top:1mm;font-size:11px}.items thead th{border-bottom:1px solid #d8dee8;padding:0 3mm 3mm;color:#475b76;font-family:'Inter','Noto Sans Arabic',sans-serif;font-weight:800;text-align:right}.items thead th.c,.items tbody td.c{text-align:center}.items thead th.l,.items tbody td.l{text-align:left}.items tbody td{padding:7mm 3mm;border-bottom:1px solid #e3e8f0;vertical-align:top;color:#10213c}.items .desc{font-size:13px;font-weight:800;line-height:1.7}.items .desc small{display:block;font-family:'Inter',sans-serif;font-size:11px;margin-top:1mm}
    .summary-box{border:1px solid #cfd8e6;border-radius:2px;margin-top:4mm;display:grid;grid-template-columns:1fr 43mm;gap:7mm;padding:3mm 5mm;align-items:center;direction:ltr;break-inside:avoid;page-break-inside:avoid}.total-line{display:grid;grid-template-columns:24mm 1fr 26mm;gap:3mm;align-items:center;padding:1.5mm 0;color:#31445f}.total-line .cur{font-family:'Inter',sans-serif;font-size:9px;font-weight:700}.total-line .lbl{text-align:right;font-weight:700;color:#475b76}.total-line .amount{font-family:'Inter',sans-serif;text-align:left;font-weight:800;color:#10213c}.payable{margin-top:2mm;background:#0f243e;color:#fff;border-radius:2px;display:grid;grid-template-columns:1fr 36mm;align-items:center;padding:4mm 6mm}.payable .p-label{text-align:right;font-size:13px;font-weight:800}.payable .p-label span{display:block;font-family:'Inter',sans-serif;font-size:9px;margin-top:1mm;font-weight:700}.payable .p-amount{font-family:'Inter',sans-serif;font-size:22px;font-weight:800;text-align:left}.payable .cur-small{font-size:8px;font-weight:500;margin-top:1mm}
    .qr-box{text-align:center;justify-self:end}.qr-frame{border:1px solid #cfd8e6;padding:3mm;background:#fff;width:39mm;height:39mm;display:flex;align-items:center;justify-content:center}.qr-frame img{width:33mm;height:33mm;object-fit:contain}.qr-caption{font-family:'Inter',sans-serif;color:#66758d;margin-top:2mm;font-size:10px}
    .signatures{display:grid;grid-template-columns:1fr 1.3fr;gap:12mm;align-items:end;margin:6mm 9mm 0;direction:ltr;break-inside:avoid;page-break-inside:avoid}.sig-title,.stamp-title{font-size:10.5px;font-weight:800;color:#263b57;margin-bottom:2mm}.signature-line{height:19mm;display:flex;align-items:end}.signature-line:after{content:"";display:block;width:48mm;border-bottom:1px solid #10213c}.signature-line img{max-height:16mm;max-width:48mm;object-fit:contain}.stamp-placeholder{border:1px dashed #cbd5e1;border-radius:4px;height:19mm;display:flex;align-items:center;justify-content:center;color:#64748b;font-weight:700;text-align:center;font-size:9.5px;padding:2mm;background:#fff}.stamp-placeholder img{max-height:17mm;max-width:62mm;object-fit:contain}
    .legal{text-align:center;color:#42536c;font-size:9px;line-height:1.45;margin:5mm 8mm 0;break-inside:avoid;page-break-inside:avoid}.footer{position:static!important;margin-top:4mm;border-top:2px solid #d9a11e;text-align:center;color:#53657f;font-size:9px;padding-top:2mm;font-family:'Inter','Noto Sans Arabic',sans-serif;break-inside:avoid;page-break-inside:avoid}@media print{body{background:#fff}.page{margin:0;box-shadow:none;overflow:visible}.footer{position:static!important}}
  `;
  const body = `<div class="page">
    <div class="top"><div><div class="invoice-card"><div class="ar">فاتورة ضريبية</div><div class="en">TAX INVOICE</div><div class="no">${invoiceRefEscape(data.invoiceNumber)}</div></div><div class="invoice-date">${invoiceRefEscape(data.issueDate)}</div></div>
    <div class="company"><div class="company-text"><h1>${invoiceRefEscape(s.companyName)}</h1><div class="en">${invoiceRefEscape(s.companyNameEn)}</div><div class="meta">CR: ${invoiceRefEscape(s.commercialReg)} : السجل التجاري<br/>VAT: ${invoiceRefEscape(s.vatNumber)} : الرقم الضريبي<br/>${invoiceRefEscape(s.email)} • ${invoiceRefEscape(s.phone)}<br/>${invoiceRefEscape(s.address)}</div></div><div class="logo-box">${logo}</div></div></div>
    <div class="rule"></div>
    <div class="claim-box"><div class="claim"><div class="label"># CLAIM</div><div class="big-val">${invoiceRefEscape(data.claimNumber)}</div></div><div class="insurance-side"><div><div class="label">INSURANCE PROVIDER / شركة التأمين</div><div class="big-val">${invoiceRefEscape(data.insuranceCompany)}</div></div><div class="insurance-logo">${insuranceLogoHtml}</div></div></div>
    <div class="vehicle-box"><div class="vehicle-cell color"><div class="label">اللون / COLOR</div><div class="v">${invoiceRefEscape(color)}</div><div class="sub">${invoiceRefEscape(data.lpoNumber || "—")}</div></div><div class="vehicle-cell"><div class="label">المركبة / VEHICLE</div><div class="v">${invoiceRefEscape([vehicle, year].filter(Boolean).join(" - ") || "—")}</div><div class="sub">VIN / رقم الهيكل</div><div class="v mono" style="font-size:12px">${invoiceRefEscape(vin)}</div></div><div class="plate-box"><div class="plate-no">${invoiceRefEscape(data.vehiclePlate || "—")}</div><div class="plate-label">PLATE / رقم اللوحة</div></div></div>
    <div class="bill-row"><div class="cell"><div class="label">تاريخ الاستحقاق / تاريخ الحقاق</div><div class="label">DUE DATE</div><div class="v mono">${invoiceRefEscape(data.paymentDueDate || data.dueDate || "—")}</div></div><div class="cell"><div class="label">الرقم التجاري</div><div class="label">COMMERCIAL ID</div><div class="v mono">${invoiceRefEscape(data.insuranceCommercialRegistration || "—")}</div></div><div class="cell"><div class="label">الرقم الضريبي</div><div class="label">VAT REG / VAT</div><div class="v mono">${invoiceRefEscape(data.insuranceTaxNumber || "—")}</div></div><div class="cell"><div class="label">إلى / BILL TO</div><div class="v">${invoiceRefEscape(data.insuranceCompany)}</div>${billToContact ? `<div class="sub">${invoiceRefEscape(billToContact)}</div>` : ""}</div></div>
    <table class="items"><thead><tr><th class="c">#</th><th>الوصف / DESCRIPTION</th><th class="c">الكمية / QTY</th><th class="l">الوحدة / RATE</th><th class="l">الإجمالي / TOTAL</th></tr></thead><tbody>${itemRows}</tbody></table>
    <div class="summary-box"><div class="totals"><div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(subtotal)}</span><span class="lbl">Subtotal / المجموع الفرعي</span></div><div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(vatAmount)}</span><span class="lbl">VAT ${invoiceRefMoney(vatRate).replace(".000", "")}% / ضريبة القيمة المضافة</span></div><div class="payable"><div class="p-amount">${invoiceRefMoney(total)}<div class="cur-small">OMR / ريال عماني</div></div><div class="p-label">الإجمالي المستحق<span>TOTAL PAYABLE</span></div></div></div><div class="qr-box"><div class="qr-frame">${data.qrDataUrl ? `<img src="${invoiceRefEscape(data.qrDataUrl)}" alt="QR"/>` : "QR"}</div><div class="qr-caption">ZATCA TLV QR</div></div></div>
    <div class="signatures"><div><div class="sig-title">التوقيع / SIGNATURE</div><div class="signature-line">${signature}</div></div><div><div class="stamp-title">ختم الشركة / COMPANY STAMP</div><div class="stamp-placeholder">${stamp}</div></div></div>
    <div class="footer">${invoiceRefEscape(s.companyNameEn)} • © ${new Date().getFullYear()} • ${invoiceRefEscape(s.companyName)}</div>
  </div>`;
  return wrapHtml(`Tax Invoice ${data.invoiceNumber}`, styles, body);
}

function renderInsuranceTaxInvoiceAlwafaReference(data: InsuranceTaxInvoiceData, language?: PdfDocumentLanguage): string {
  const s = getTemplateSettings();
  const arabicLabel = (label: string) => language === "en" ? "" : `<div class="label-ar">${label}</div>`;
  const caption = (label: string) => language === "en" ? "" : `${label}<br/>`;
  const isCustomerInvoice = data.recipientKind === "customer";
  const subtotal = Number(data.subtotal || 0);
  const vatAmount = Number(data.taxTotal ?? Math.max(0, Number(data.total || 0) - subtotal));
  const total = Number(data.total || Number((subtotal + vatAmount).toFixed(3)));
  const vatRate = subtotal > 0 ? Number(((vatAmount / subtotal) * 100).toFixed(3)) : Number(s.vatRate || 5);
  const custom = {
    vin: invoiceRefCustom(data, ["vin", "chassis", "vehicle identification", "رقم الهيكل"]),
    color: invoiceRefCustom(data, ["color", "colour", "اللون"]),
    contact: invoiceRefCustom(data, ["contact", "responsible", "employee", "مسؤول"]),
    insuranceLogoUrl: invoiceRefCustom(data, ["insurance logo", "logo url", "شعار التأمين"]),
  };
  const recipientName = isCustomerInvoice ? data.customerName : data.insuranceCompany;
  const recipientReference = isCustomerInvoice ? (data.recipientReference || "—") : (data.claimNumber || "—");
  const recipientCommercialRegistration = data.insuranceCommercialRegistration || "—";
  const recipientTaxNumber = data.insuranceTaxNumber || "—";
  const [vehicleNameRaw = "", vehicleYearRaw = ""] = String(data.vehicleInfo || "").split(" - ");
  const vehicleName = vehicleNameRaw || data.vehicleInfo || "—";
  const vehicleYear = vehicleYearRaw || "";
  const plateRaw = String(data.vehiclePlate || "—").trim();
  const headerLogoUrl = String(s.logoUrl || "").trim();
  const logoHtml = headerLogoUrl
    ? `<img src="${invoiceRefEscape(headerLogoUrl)}" alt="Company logo"/>`
    : `<div class="brand-fallback">ALWAFA</div>`;
  const insuranceLogoHtml = custom.insuranceLogoUrl
    ? `<img src="${invoiceRefEscape(custom.insuranceLogoUrl)}" alt="Insurance logo"/>`
    : `<div class="insurance-logo-fallback">${invoiceRefEscape(isCustomerInvoice ? "CU" : String(data.insuranceCompany || "INS").slice(0, 2).toUpperCase())}</div>`;
  const signatureHtml = s.signatureUrl ? `<img src="${invoiceRefEscape(s.signatureUrl)}" alt="Signature"/>` : "";
  const stampHtml = s.stampEnabled && s.stampOnInvoice && s.stampUrl
    ? `<img src="${invoiceRefEscape(s.stampUrl)}" alt="Company stamp"/>`
    : "";
  const items = Array.isArray(data.items) ? data.items.filter((item) => String(item.description || "").trim()) : [];
  const itemRows = (items.length ? items : [{
    description: isCustomerInvoice
      ? `${pdfLanguageLabel("خدمات صيانة وإصلاح", "Maintenance and repair services", language)}<br/><strong>${invoiceRefEscape(data.invoiceNumber)}</strong>`
      : `${pdfLanguageLabel("خدمة إصلاح شامل وفق رقم المطالبة", "Comprehensive repair under claim", language)}<br/><strong>${invoiceRefEscape(data.claimNumber)}</strong>`,
    quantity: 1,
    unitPrice: subtotal,
  }]).map((item: any, index: number) => {
    const qty = Number(item.quantity ?? 1);
    const rate = Number(item.unitPrice ?? item.unit_price ?? subtotal);
    const lineTotal = Number((qty * rate).toFixed(3));
    return `<tr>
      <td class="c mono">${index + 1}</td>
      <td class="desc">${invoiceRefEscape(item.description).replace(/&lt;br\/&gt;/g, "<br/>").replace(/&lt;strong&gt;/g, "<strong>").replace(/&lt;\/strong&gt;/g, "</strong>")}</td>
      <td class="c mono">${invoiceRefMoney(qty)}</td>
      <td class="c mono">${invoiceRefMoney(rate)}</td>
      <td class="c mono">${invoiceRefMoney(lineTotal)}</td>
    </tr>`;
  }).join("");
  const styles = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;600;700;800&family=Inter:wght@400;500;600;700;800&display=swap');
    @page{size:A4;margin:0}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;background:#fff;color:#071b39}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;font-size:10px}
    .page{width:210mm;height:297mm;max-height:297mm;margin:0 auto;padding:6mm 7mm 8mm;background:#fff;position:relative;overflow:hidden}
    .mono,.money{font-family:'Inter','Noto Sans Arabic',sans-serif;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}
    .top{display:grid;grid-template-columns:52mm minmax(64mm,1fr) 58mm;gap:4mm;align-items:start;direction:ltr;margin-bottom:5mm;position:relative}
    .invoice-card{width:52mm;background:linear-gradient(135deg,#061a32,#082b4b);color:#fff;border-radius:1.5mm;text-align:center;padding:5mm 4mm 4mm;box-shadow:0 2px 7px rgba(5,24,45,.18)}
    .invoice-card .ar{font-size:12px;font-weight:800;margin-bottom:1.4mm}.invoice-card .en{font-family:'Inter',sans-serif;font-size:8.8px;font-weight:800;letter-spacing:.5px;margin-bottom:2mm}.invoice-card .no{font-family:'Inter',sans-serif;font-size:22px;font-weight:800;line-height:1;letter-spacing:1px}
    .invoice-date{width:52mm;text-align:center;margin-top:2mm;color:#10213c;font-family:'Inter',sans-serif;font-size:9.5px}
    .brand-center{grid-column:2;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;text-align:center;min-height:27mm;direction:rtl;padding-top:0;min-width:0;overflow:visible}
    .logo-box{width:22mm;height:14mm;display:flex;align-items:flex-start;justify-content:center;margin-bottom:1mm}.logo-box img{max-width:22mm;max-height:14mm;object-fit:contain}.brand-fallback{width:15mm;height:14mm;background:#071b39;border:.8mm solid #d8a01d;color:#d8a01d;display:flex;align-items:end;justify-content:center;padding-bottom:1.2mm;font-family:'Inter',sans-serif;font-size:7px;font-weight:800}
    .brand-name-ar{font-size:7.2px;font-weight:800;line-height:1.35;color:#071b39;width:100%;max-width:64mm;margin:0 0 .4mm;white-space:nowrap;overflow:visible;text-overflow:clip}
    .brand-name-en{font-family:Arial,'Inter',sans-serif;font-size:6.6px;font-weight:700;line-height:1.35;color:#071b39;width:100%;max-width:66mm;direction:ltr;white-space:nowrap;overflow:visible;text-overflow:clip;letter-spacing:0;display:flex;align-items:center;justify-content:center;gap:1.15mm}
    .brand-name-en span{display:inline-block;white-space:nowrap}
    .company{grid-column:3;text-align:right;padding-top:.5mm;direction:rtl;max-width:58mm}.company .meta{display:grid;gap:.45mm;align-items:center;text-align:right;direction:rtl;font-family:'Inter','Noto Sans Arabic',sans-serif;color:#10213c;font-size:8.4px;line-height:1.18}.company .meta span{display:block}.company .meta .ltr{direction:ltr;text-align:right;unicode-bidi:embed}
    .card{border:1px solid #112b50;border-radius:1.5mm;margin-bottom:3mm;break-inside:avoid;page-break-inside:avoid;background:#fff}
    .claim-card{height:27mm;display:grid;grid-template-columns:1fr 22mm 1.25fr;align-items:center;padding:3mm 4mm;direction:ltr}.claim-left{text-align:left}.claim-mid{text-align:center}.claim-right{text-align:center;direction:rtl}
    .label-ar{font-weight:700;color:#071b39;font-size:9px}.label-en{font-family:'Inter',sans-serif;text-transform:uppercase;font-size:7.5px;color:#071b39;font-weight:800;letter-spacing:.12px;word-spacing:1.4px;white-space:nowrap}.big{font-size:11.5px;font-weight:800;color:#071b39;line-height:1.35}.insurance-logo{width:18mm;height:18mm;margin:auto;border:1px solid #cdd6e3;border-radius:50%;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#fff}.insurance-logo img{max-width:16mm;max-height:16mm;object-fit:contain}.insurance-logo-fallback{font-family:'Inter',sans-serif;font-size:9px;font-weight:800;color:#071b39}
    .lpo-under-claim{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:8px;font-weight:700;margin-top:1.2mm;color:#10213c;direction:ltr}
    .vehicle-card{height:24mm;display:grid;grid-template-columns:1.05fr 1.35fr 1fr 1fr;align-items:center;text-align:center;direction:ltr;overflow:hidden}.vehicle-cell{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:1.8mm 2mm;border-inline-start:1px solid #cfd8e6}.vehicle-cell:first-child{border-inline-start:0}.vehicle-cell .value{font-size:10px;font-weight:800;margin-top:1.3mm}.vehicle-cell .dash{font-size:11px;font-weight:800}
    .bill-card{height:31mm;display:grid;grid-template-columns:1fr 1.12fr 1.12fr 1.55fr;align-items:stretch;text-align:center;direction:ltr;overflow:hidden}.bill-cell{display:flex;flex-direction:column;justify-content:center;align-items:center;padding:2mm 2mm;border-inline-start:1px solid #cfd8e6}.bill-cell:first-child{border-inline-start:0}.bill-cell .value{font-size:9.8px;font-weight:800;margin-top:1.8mm;line-height:1.35}.bill-cell.bill-to{align-items:center;direction:rtl}
    table.items{width:100%;border-collapse:collapse;margin-bottom:4mm;font-size:9.5px;border:1px solid #112b50;break-inside:avoid;page-break-inside:avoid}.items th{background:#071b39;color:#fff;padding:2.4mm 2mm;text-align:center;font-weight:800;border-left:1px solid rgba(255,255,255,.35)}.items td{padding:3.2mm 2mm;text-align:center;vertical-align:middle;border-top:1px solid #cfd8e6;border-left:1px solid #cfd8e6;color:#071b39}.items .desc{font-size:10.5px;font-weight:700;line-height:1.42;direction:rtl}.items .desc strong{font-family:'Inter',sans-serif;font-size:9.5px;direction:ltr;unicode-bidi:embed}
    .summary-row{display:grid;grid-template-columns:94mm 1fr;gap:12mm;align-items:center;margin-bottom:3.5mm;break-inside:avoid;page-break-inside:avoid;direction:ltr}.totals{border:1px solid #112b50;border-radius:1.5mm;padding:2.5mm 4mm}.total-line{display:grid;grid-template-columns:17mm 25mm 1fr;gap:2mm;align-items:center;padding:1.3mm 0}.total-line .cur{font-family:'Inter',sans-serif;font-weight:800;font-size:8px}.total-line .amount{font-family:'Inter',sans-serif;font-weight:800;font-size:10.5px}.total-line .lbl{text-align:right;font-weight:700;line-height:1.22;font-size:9px}.separator{height:1px;background:#071b39;margin:1.3mm 0 2mm}.payable{background:linear-gradient(135deg,#061a32,#082b4b);color:#fff!important;border-radius:1.4mm;padding:3mm 4mm;display:grid;grid-template-columns:1fr 39mm;align-items:center}.payable .amount{font-family:'Inter',sans-serif;font-size:18px;font-weight:800;text-align:left;color:#fff!important}.payable .label{text-align:right;font-weight:800;font-size:10.5px;line-height:1.35;color:#fff!important}.payable .label .label-en{color:#fff!important;word-spacing:1.8px;letter-spacing:.12px}.payable .currency{font-size:8px;margin-inline-start:2mm;color:#fff!important}
    .qr-wrap{text-align:center}.qr-frame{width:27mm;height:27mm;border:1px solid #cbd5e1;padding:1.5mm;margin:0 auto 2mm;display:flex;align-items:center;justify-content:center;background:#fff}.qr-frame img{width:23mm;height:23mm;object-fit:contain}.qr-caption{font-family:'Inter',sans-serif;font-size:8px;color:#071b39}
    .signature-row{display:grid;grid-template-columns:1fr 1fr;gap:17mm;align-items:end;margin:0 8mm 3mm;direction:ltr;break-inside:avoid;page-break-inside:avoid}.sig-box{text-align:left}.stamp-box{text-align:center}.sig-title,.stamp-title{font-size:8.7px;font-weight:700;color:#071b39;margin-bottom:2mm;line-height:1.25}.sig-line{height:12mm;border-bottom:1px solid #071b39;display:flex;align-items:end;justify-content:center}.sig-line img{max-width:42mm;max-height:10mm;object-fit:contain}.stamp-frame{min-height:12mm;border:1px dashed #9db0c8;border-radius:1.5mm;display:flex;align-items:center;justify-content:center;max-width:46mm;margin:0 auto;padding:.8mm}.stamp-frame img{width:auto;height:auto;max-width:44mm;max-height:18mm;object-fit:contain}
    .footer{border-top:1.2px solid #d8a01d;text-align:center;padding-top:1.5mm;font-size:8.2px;font-family:'Inter','Noto Sans Arabic',sans-serif;letter-spacing:.3px;color:#071b39;break-inside:avoid;page-break-inside:avoid;margin-bottom:0}.thanks{display:inline-flex;gap:9mm;align-items:center;justify-content:center}
    @media print{html,body{background:#fff}.page{margin:0;box-shadow:none;height:297mm;max-height:297mm;overflow:hidden}.card,.items,.summary-row,.signature-row,.footer{break-inside:avoid;page-break-inside:avoid}}
  `;
  const dueDate = data.paymentDueDate || (data as any).dueDate || "—";
  const billToAddress = data.insuranceAddress || [data.insurancePoBox, data.insuranceBranchCity].filter(Boolean).join("، ") || "—";
  const companyNameAr = s.companyName || "شركة الوفاء للأعمال المتكاملة";
  const companyNameEn = s.companyNameEn || "Alwafa Integrated Services";
  const companyMetaHtml = [
    s.commercialReg ? `<span class="ltr">CR: ${invoiceRefEscape(s.commercialReg)}</span>` : "",
    s.vatNumber ? `<span class="ltr">VAT: ${invoiceRefEscape(s.vatNumber)}</span>` : "",
    s.phone ? `<span class="ltr">${invoiceRefEscape(s.phone)}</span>` : "",
    s.email ? `<span class="ltr">${invoiceRefEscape(s.email)}</span>` : "",
    (s as any).website ? `<span class="ltr">${invoiceRefEscape((s as any).website)}</span>` : "",
    (language === "en" ? s.addressEn : s.address) ? `<span>${invoiceRefEscape(language === "en" ? s.addressEn : s.address)}</span>` : "",
  ].filter(Boolean).join("");
  const body = `<div class="page">
    <header class="top">
      <div><div class="invoice-card">${language === "en" ? "" : '<div class="ar">فاتورة ضريبية</div>'}<div class="en">TAX INVOICE</div><div class="no">${invoiceRefEscape(data.invoiceNumber)}</div></div><div class="invoice-date">${invoiceRefEscape(data.issueDate)}</div></div>
      <div class="brand-center"><div class="logo-box">${logoHtml}</div>${language === "en" ? "" : `<div class="brand-name-ar">${invoiceRefEscape(companyNameAr)}</div>`}<div class="brand-name-en">${invoiceRefEnglishWordSpans(companyNameEn)}</div></div>
      <div class="company"><div class="meta">${companyMetaHtml}</div></div>
    </header>
    <section class="card claim-card">
      <div class="claim-left">${arabicLabel(isCustomerInvoice ? "مرجع الفاتورة" : "رقم المطالبة")}<div class="label-en">${isCustomerInvoice ? "INVOICE REFERENCE" : "CLAIM"}</div><div class="big mono">${invoiceRefEscape(recipientReference)}</div>${!isCustomerInvoice && data.lpoNumber ? `<div class="lpo-under-claim">LPO - ${invoiceRefEscape(data.lpoNumber)}</div>` : ""}</div>
      <div class="claim-mid"><div class="insurance-logo">${insuranceLogoHtml}</div></div>
      <div class="claim-right">${arabicLabel(isCustomerInvoice ? "العميل" : "شركة التأمين")}<div class="label-en">${isCustomerInvoice ? "CUSTOMER" : "INSURANCE PROVIDER"}</div><div class="big">${invoiceRefEscape(recipientName || "—")}</div></div>
    </section>
    <section class="card vehicle-card">
      <div class="vehicle-cell">${arabicLabel("اللون")}<div class="label-en">COLOR</div><div class="value">${invoiceRefEscape(custom.color || "—")}</div></div>
      <div class="vehicle-cell">${arabicLabel("المركبة")}<div class="label-en">VEHICLE</div><div class="value">${invoiceRefEscape([vehicleName, vehicleYear].filter(Boolean).join(" - "))}</div></div>
      <div class="vehicle-cell">${arabicLabel("رقم اللوحة")}<div class="label-en">PLATE NO.</div><div class="value mono">${invoiceRefEscape(plateRaw)}</div></div>
      <div class="vehicle-cell">${arabicLabel("رقم الهيكل")}<div class="label-en">VIN</div><div class="dash mono">${invoiceRefEscape(custom.vin || "---")}</div></div>
    </section>
    <section class="card bill-card">
      <div class="bill-cell">${arabicLabel("تاريخ الاستحقاق")}<div class="label-en">DUE DATE</div><div class="value mono">${invoiceRefEscape(dueDate)}</div></div>
      <div class="bill-cell">${arabicLabel("السجل التجاري")}<div class="label-en">COMMERCIAL REG</div><div class="value mono">${invoiceRefEscape(recipientCommercialRegistration)}</div></div>
      <div class="bill-cell">${arabicLabel("رقم الضريبة")}<div class="label-en">VAT REG NO.</div><div class="value mono">${invoiceRefEscape(recipientTaxNumber)}</div></div>
      <div class="bill-cell bill-to">${arabicLabel("الفواتير إلى")}<div class="label-en">BILLED TO</div><div class="value">${invoiceRefEscape(recipientName || "—")}</div>${data.recipientPhone ? `<div class="value mono" style="font-size:9.5px;font-weight:600">${invoiceRefEscape(data.recipientPhone)}</div>` : custom.contact ? `<div class="value" style="font-size:9.5px;font-weight:600">${invoiceRefEscape(custom.contact)}</div>` : ""}<div class="value" style="font-size:9px;font-weight:500">${invoiceRefEscape(billToAddress)}</div></div>
    </section>
    <table class="items"><thead><tr><th style="width:18mm">#</th><th>${caption("الوصف")}<span class="label-en">DESCRIPTION</span></th><th style="width:26mm">${caption("الكمية")}<span class="label-en">QTY</span></th><th style="width:38mm">${caption("السعر (ر.ع)")}<span class="label-en">RATE</span></th><th style="width:32mm">${caption("الإجمالي (ر.ع)")}<span class="label-en">TOTAL</span></th></tr></thead><tbody>${itemRows}</tbody></table>
    <section class="summary-row">
      <div class="totals">
        <div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(subtotal)}</span><span class="lbl">${caption("المبلغ قبل الضريبة")}<span class="label-en">Subtotal</span></span></div>
        <div class="total-line"><span class="cur">OMR</span><span class="amount">${invoiceRefMoney(vatAmount)}</span><span class="lbl">${caption("ضريبة القيمة المضافة (VAT)")}<span class="label-en">VAT ${invoiceRefMoney(vatRate).replace(".000", "")}%</span></span></div>
        <div class="separator"></div>
        <div class="payable"><div class="amount">${invoiceRefMoney(total)} <span class="currency">${pdfLanguageLabel("(ر.ع)", "OMR", language)}</span></div><div class="label">${caption("الإجمالي المستحق")}<span class="label-en">TOTAL PAYABLE</span></div></div>
      </div>
      <div class="qr-wrap"><div class="qr-frame">${data.qrDataUrl ? `<img src="${invoiceRefEscape(data.qrDataUrl)}" alt="QR"/>` : "QR"}</div><div class="qr-caption">ZATCA TIN QR</div></div>
    </section>
    <section class="signature-row">
      <div class="sig-box"><div class="sig-title">${caption("التوقيع")}<span class="label-en">SIGNATURE</span></div><div class="sig-line">${signatureHtml}</div></div>
      <div class="stamp-box"><div class="stamp-title">${caption("ختم الشركة")}<span class="label-en">COMPANY STAMP</span></div><div class="stamp-frame">${stampHtml}</div></div>
    </section>
    <footer class="footer"><div class="thanks">${language === "en" ? "" : "<span>شكراً لتعاملكم معنا</span>"}<span>THANK YOU FOR YOUR BUSINESS</span></div></footer>
  </div>`;
  return wrapHtml(`Tax Invoice ${data.invoiceNumber}`, styles, body, language);
}

/**
 * Cash sales document rendered with the insurance invoice visual layout only.
 * The source, accounting, payments and identifiers remain cash-invoice data.
 */
export function getCashInvoiceInsuranceStyleHtml(data: CashInvoiceInsuranceStyleData): string {
  return renderInsuranceTaxInvoiceAlwafaReference({
    ...data,
    recipientKind: "customer",
    recipientReference: data.referenceNumber || data.number,
    recipientPhone: data.customerPhone,
    insuranceCompany: data.customerName,
    claimNumber: "",
    insuranceCommercialRegistration: data.customerCommercialRegistration,
    insuranceTaxNumber: data.customerTaxNumber,
    insuranceAddress: data.customerAddress,
    vehiclePlate: data.vehiclePlate,
    vehicleInfo: data.vehicleInfo,
    invoiceNumber: data.invoiceNumber,
    paymentDueDate: data.paymentDueDate,
    customFields: [
      ...(data.customFields || []),
      { label: "vin", value: data.vehicleVin || "" },
      { label: "color", value: data.vehicleColor || "" },
    ],
  });
}

export function getInsuranceTaxInvoiceHtml(data: InsuranceTaxInvoiceData, language?: PdfDocumentLanguage): string {
  return renderInsuranceTaxInvoiceAlwafaReference(data, language);
  const custom = tryCustomTemplate("insurance_tax_invoice", { ...data, ...getTemplateSettings() }, `InsuranceTaxInvoice ${(data as any).invoiceNumber || ""}`);
  if (custom) return custom;
  const s = getTemplateSettings();

  // === Daftra-style template (matches reference screenshot) ===
  // English-leading layout: bilingual labels with English first; minimalist black/white tables
  const styles = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Inter','Noto Sans Arabic','Segoe UI',sans-serif;color:#1a1a1a;background:#fff;padding:0;font-size:12px}
    .page{width:210mm;min-height:297mm;margin:0 auto;background:white;padding:14mm 16mm;position:relative}

    /* Header — logo + bilingual company name + Tax Invoice title */
    .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0284c7;padding-bottom:12px;margin-bottom:14px;background:linear-gradient(90deg,rgba(2,132,199,0.05),transparent 60%);padding:10px 12px 12px;border-radius:6px 6px 0 0}
    .top .left img{max-height:64px;max-width:160px;object-fit:contain;margin-bottom:4px;display:block}
    .top .left .name-en{font-size:15px;font-weight:800;letter-spacing:0.4px;color:#0c4a6e}
    .top .left .name-ar{font-size:11px;font-weight:600;color:#444;font-family:'Noto Sans Arabic',sans-serif;direction:rtl}
    .top .left .meta{font-size:9.5px;color:#666;line-height:1.6;margin-top:4px}
    .top .right{text-align:left}
    .top .right .title{font-size:20px;font-weight:800;letter-spacing:1.2px;color:#0c4a6e;text-transform:uppercase}
    .top .right .title-ar{font-size:11px;color:#0369a1;font-family:'Noto Sans Arabic',sans-serif;direction:rtl;margin-top:2px;font-weight:600}

    /* Top key-value summary block (matches the screenshot's two-column header) */
    .summary{display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid #1a1a1a;margin-bottom:14px;font-size:11px}
    .summary .col{padding:8px 12px}
    .summary .col + .col{border-right:1px solid #1a1a1a}
    .summary .row{display:flex;justify-content:space-between;padding:3px 0;gap:14px}
    .summary .row .k{color:#555;font-weight:500;font-family:'Inter',sans-serif}
    .summary .row .k .ar{font-family:'Noto Sans Arabic',sans-serif;color:#888;font-size:10px;display:inline-block;margin-right:4px}
    .summary .row .v{font-weight:700;color:#1a1a1a;font-family:'Inter',sans-serif;text-align:left}
    .tax-tag{display:inline-block;background:#0c4a6e;color:#fff;padding:2px 8px;border-radius:3px;font-weight:700;letter-spacing:1px;font-size:10px}
    .lpo-tag{display:inline-block;background:linear-gradient(135deg,#0284c7,#0ea5e9);color:#fff;padding:3px 10px;border-radius:4px;font-weight:800;letter-spacing:1px;font-size:11px;box-shadow:0 1px 3px rgba(2,132,199,0.4)}
    .lpo-row{background:linear-gradient(90deg,rgba(14,165,233,0.08),transparent);border-radius:4px;padding:4px 6px !important}

    /* Items table */
    table.items{width:100%;border-collapse:collapse;margin-top:6px;font-size:11px}
    table.items thead th{background:#f5f5f5;border:1px solid #1a1a1a;padding:8px 10px;font-weight:700;text-align:left;font-family:'Inter',sans-serif}
    table.items thead th .ar{display:block;font-size:9px;color:#777;font-family:'Noto Sans Arabic',sans-serif;font-weight:500;margin-top:1px}
    table.items tbody td{border:1px solid #ccc;padding:7px 10px;vertical-align:top}
    table.items tbody td.num{text-align:left;font-family:'Inter',sans-serif;font-weight:600;direction:ltr;width:130px}
    table.items tbody td.idx{text-align:center;width:50px;color:#666;font-family:'Inter',sans-serif}

    /* Totals — same minimal style as the screenshot */
    .totals{margin-top:0;border-collapse:collapse;width:100%;font-size:11.5px}
    .totals td{padding:6px 10px;border:1px solid #ccc}
    .totals tr.subtotal td{background:#fafafa}
    .totals tr.grand td{background:#1a1a1a;color:#fff;font-weight:700;font-size:13px}
    .totals tr.grand td.label{letter-spacing:0.5px}
    .totals .lbl{font-weight:600;width:60%}
    .totals .lbl .ar{font-family:'Noto Sans Arabic',sans-serif;color:#888;font-size:10px;font-weight:500;display:inline-block;margin-right:6px}
    .totals .val{text-align:left;font-family:'Inter',sans-serif;direction:ltr}

    /* Footer area — QR + bank + signatures */
    .footer-area{margin-top:20px;display:grid;grid-template-columns:1fr auto;gap:18px;align-items:flex-end}
    .footer-area .qr-box{text-align:center}
    .footer-area .qr-box img{width:120px;height:120px;border:1px solid #ddd;padding:4px;background:white;display:block}
    .footer-area .qr-box .lbl{font-size:9px;color:#888;margin-top:4px;font-family:'Inter',sans-serif;letter-spacing:0.5px}
    .footer-area .left{font-size:10.5px;color:#444;line-height:1.7}
    .footer-area .left strong{color:#1a1a1a}
    .footer-area .left .ar{font-family:'Noto Sans Arabic',sans-serif;color:#666;display:inline-block;margin-right:6px}

    .bank{margin-top:14px;border:1px solid #1a1a1a;padding:8px 12px;font-size:10.5px;background:#fafafa}
    .bank .h{font-weight:700;color:#1a1a1a;margin-bottom:4px;letter-spacing:0.3px;font-size:11px}
    .bank .h .ar{font-family:'Noto Sans Arabic',sans-serif;color:#888;font-weight:500;margin-right:6px;font-size:10px}
    .bank .row{display:flex;justify-content:space-between;padding:2px 0;font-family:'Inter',sans-serif}
    .bank .row .k{color:#666}

    .stamp-row{margin-top:24px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px}
    .stamp-row .col{text-align:center;padding-top:36px;border-top:1px solid #888;font-size:10px;color:#666;font-family:'Inter',sans-serif}
    .stamp-row .col .ar{display:block;font-family:'Noto Sans Arabic',sans-serif;color:#999;font-size:9.5px;margin-top:1px}

    .doc-footer{margin-top:18px;text-align:center;font-size:9px;color:#999;border-top:1px solid #eee;padding-top:6px;font-family:'Inter',sans-serif}
    @media print{body{padding:0}.page{margin:0;padding:14mm 16mm}}
  `;

  // ─── Items rows ─────────────────────────────────────────
  const itemsRows = data.items.filter(i => i.description.trim()).map((item, i) => {
    const line = item.quantity * item.unitPrice;
    const afterDisc = line - (line * item.discount) / 100;
    const lineTotal = afterDisc; // VAT shown separately at the bottom (matches screenshot style)
    return `<tr>
      <td class="idx">${i + 1}</td>
      <td>${escapeHtml(item.description)}</td>
      <td class="num">${omr(lineTotal)}</td>
    </tr>`;
  }).join('');

  // ─── Bank block ─────────────────────────────────────────
  const bankBlock = (data.insuranceBankName || data.insuranceIban) ? `
    <div class="bank">
      <div class="h">Bank Transfer Details <span class="ar">بيانات التحويل البنكي</span></div>
      ${data.insuranceBankName ? `<div class="row"><span class="k">Bank / البنك</span><span>${escapeHtml(data.insuranceBankName)}</span></div>` : ''}
      ${data.insuranceBankAccountName ? `<div class="row"><span class="k">Account Name / اسم الحساب</span><span>${escapeHtml(data.insuranceBankAccountName)}</span></div>` : ''}
      ${data.insuranceIban ? `<div class="row"><span class="k">IBAN</span><span style="letter-spacing:1px;font-weight:700">${escapeHtml(data.insuranceIban)}</span></div>` : ''}
    </div>` : '';

  // ─── Vehicle / claim metadata extraction (from data.vehicleInfo + customFields) ───
  // vehicleInfo is usually "Make Model - Year"
  const vehMake = (data.vehicleInfo || "").split(/\s+/)[0] || "—";
  const vehModelParts = (data.vehicleInfo || "").split(/\s+/).slice(1).join(" ").split("-")[0].trim() || "—";

  const body = `<div class="page">
    <!-- Top header -->
    <div class="top">
      <div class="left">
        ${s.logoUrl ? `<img src="${safePdfImageSrc(s.logoUrl)}" alt="logo"/>` : ''}
        <div class="name-en">${escapeHtml(s.companyNameEn)}</div>
        <div class="name-ar">${escapeHtml(s.companyName)}</div>
        <div class="meta">
          ${escapeHtml(s.address)}<br/>
          ${escapeHtml(s.phone)} • ${escapeHtml(s.email)}
        </div>
      </div>
      <div class="right">
        <div class="title">Tax Invoice</div>
        <div class="title-ar">فاتورة ضريبية</div>
      </div>
    </div>

    <!-- Two-column key-value summary (matches reference) -->
    <div class="summary">
      <div class="col">
        <div class="row"><span class="k">Invoice number <span class="ar">رقم الفاتورة</span></span><span class="v">${escapeHtml(data.invoiceNumber)}</span></div>
        <div class="row"><span class="k">Invoice date <span class="ar">تاريخ الفاتورة</span></span><span class="v">${escapeHtml(data.issueDate)}</span></div>
        <div class="row"><span class="k">Vehicle Make <span class="ar">صنع المركبة</span></span><span class="v">${escapeHtml(vehMake)}</span></div>
        <div class="row"><span class="k">Model <span class="ar">الموديل</span></span><span class="v">${escapeHtml(vehModelParts)}</span></div>
        <div class="row"><span class="k">Reg. No. <span class="ar">رقم اللوحة</span></span><span class="v">${escapeHtml(data.vehiclePlate || '—')}</span></div>
        <div class="row"><span class="k">Claim No. <span class="ar">رقم المطالبة</span></span><span class="v">${escapeHtml(data.claimNumber)}</span></div>
        ${data.lpoNumber ? `<div class="row lpo-row"><span class="k"><span class="lpo-tag">LPO</span> <span class="ar">رقم أمر الشراء</span></span><span class="v" style="color:#0284c7;font-weight:800">${escapeHtml(data.lpoNumber)}</span></div>` : ''}
      </div>
      <div class="col">
        <div class="row"><span class="k">Invoice to <span class="ar">إلى</span></span><span class="v">${escapeHtml(data.insuranceCompany)}</span></div>
        ${data.insuranceAddress ? `<div class="row"><span class="k">Address <span class="ar">العنوان</span></span><span class="v" style="font-weight:500;font-size:10.5px;text-align:left">${escapeHtml(data.insuranceAddress)}</span></div>` : ''}
        ${data.insurancePoBox ? `<div class="row"><span class="k">P.O. Box <span class="ar">ص.ب</span></span><span class="v">${escapeHtml(data.insurancePoBox)}</span></div>` : ''}
        ${data.insuranceTaxNumber ? `<div class="row"><span class="k"><span class="tax-tag">TAX</span></span><span class="v">${escapeHtml(data.insuranceTaxNumber)}</span></div>` : ''}
        ${data.insuranceCommercialRegistration ? `<div class="row"><span class="k">CR No. <span class="ar">السجل التجاري</span></span><span class="v">${escapeHtml(data.insuranceCommercialRegistration)}</span></div>` : ''}
        ${data.paymentDueDate ? `<div class="row"><span class="k">Due Date <span class="ar">الاستحقاق</span></span><span class="v">${escapeHtml(data.paymentDueDate)}</span></div>` : ''}
      </div>
    </div>

    <!-- Items -->
    <table class="items">
      <thead>
        <tr>
          <th style="width:50px;text-align:center">Item <span class="ar">البند</span></th>
          <th>Description <span class="ar">الوصف</span></th>
          <th style="width:130px;text-align:left">Total <span class="ar">الإجمالي</span></th>
        </tr>
      </thead>
      <tbody>${itemsRows || `<tr><td class="idx">1</td><td>The vehicle has been repaired in accordance with the report.</td><td class="num">${omr(data.subtotal)}</td></tr>`}</tbody>
    </table>

    <!-- Totals -->
    <table class="totals">
      <tr class="subtotal"><td class="lbl">Subtotal <span class="ar">المجموع الفرعي</span></td><td class="val">${omr(data.subtotal)}</td></tr>
      ${data.discountTotal > 0 ? `<tr><td class="lbl">Discount <span class="ar">الخصم</span></td><td class="val" style="color:#c33">- ${omr(data.discountTotal)}</td></tr>` : ''}
      <tr><td class="lbl">VAT 5% <span class="ar">ضريبة القيمة المضافة</span></td><td class="val">${omr(data.taxTotal)}</td></tr>
      <tr class="grand"><td class="lbl label">Total <span class="ar" style="color:#bbb">الإجمالي</span></td><td class="val">${omr(data.total)}</td></tr>
      <tr><td class="lbl">Paid <span class="ar">مدفوع</span></td><td class="val">${omr(0)}</td></tr>
      <tr><td class="lbl">Amount Due <span class="ar">الرصيد المستحق</span></td><td class="val" style="font-weight:700">${omr(data.total)}</td></tr>
    </table>

    ${bankBlock}

    <!-- Footer area: QR -->
    <div class="footer-area">
      <div class="left">
        ${data.notes ? `<strong>Notes <span class="ar">ملاحظات</span>:</strong> ${escapeHtml(data.notes)}` : ''}
      </div>
      ${data.qrDataUrl ? `
        <div class="qr-box">
          <img src="${safePdfImageSrc(data.qrDataUrl)}" alt="QR"/>
          <div class="lbl">ZATCA / TLV QR</div>
        </div>` : ''}
    </div>

    <!-- Signatures -->
    <div class="stamp-row">
      <div class="col">Accountant <span class="ar">المحاسب</span></div>
      <div class="col">Workshop Manager <span class="ar">مدير الورشة</span></div>
      <div class="col">Insurer Stamp & Sign <span class="ar">ختم وتوقيع شركة التأمين</span></div>
    </div>

    ${stampSignatureHtml(s, "invoice")}

    <div class="doc-footer">${escapeHtml(s.companyNameEn)} • ${escapeHtml(s.companyName)} • © ${new Date().getFullYear()}</div>
  </div>`;

  return wrapHtml(`Tax Invoice ${data.invoiceNumber}`, styles, body);
}

// ===== VEHICLE DELIVERY RECEIPT (إقرار استلام سيارة من الورشة) =====
export interface VehicleDeliveryReceiptData {
  workflowRequirementOverrideId?: string;
  receiptNumber: string;
  date: string;
  time?: string;
  workOrderNumber?: string;
  customerName: string;
  customerPhone?: string;
  customerIdNumber?: string;
  recipientType?: string;
  receiverName?: string;
  receiverPhone?: string;
  receiverIdNumber?: string;
  receiverRelationship?: string;
  vehicleType: string;
  model?: string;
  year?: number | string;
  plateNumber: string;
  vin?: string;
  color?: string;
  mileageOut?: string;
  vehicleCondition?: string;
  workshopRepresentative?: string;
  workSummary?: string;
  partsReplaced?: string;
  warrantyNotes?: string;
  satisfactionNotes?: string;
  declarationAr?: string;
  declarationEn?: string;
  deliveryPhotoUrls?: string[];
  signatureDataUrl?: string;
  signatureMethod?: "electronic" | "paper";
  paperSignatureConfirmed?: boolean;
  idPhotoDataUrl?: string;
}

export function getVehicleDeliveryReceiptHtml(data: VehicleDeliveryReceiptData, language?: PdfDocumentLanguage): string {
  const s = getTemplateSettings();
  const text = (ar: string, en: string) => pdfLanguageLabel(ar, en, language);
  const label = (ar: string, en: string) => lbl(ar, en, language);
  const section = (ar: string, en: string) => sectionTitle(ar, en, language);
  const recipientLabels: Record<string, string> = {
    customer: text("العميل / Customer", "Customer"),
    owner: text("المالك / Owner", "Owner"),
    representative: text("مندوب عن العميل / Representative", "Representative"),
    driver: text("سائق / Driver", "Driver"),
    tow_truck: text("سائق رافعة / Tow-truck Driver", "Tow-truck Driver"),
    insurance_representative: text("مندوب التأمين / Insurance Representative", "Insurance Representative"),
  };
  const recipientType = recipientLabels[data.recipientType || "customer"] || data.recipientType || recipientLabels.customer;
  const deliveryCompactStyles = `
    <style>
      .vehicle-delivery-page{padding:9mm 11mm 13mm!important;font-size:8.5px!important;line-height:1.28!important}
      .vehicle-delivery-page .header{margin-bottom:6px!important;padding-bottom:5px!important}
      .vehicle-delivery-page .section-title{font-size:9.3px!important;margin:7px 0 4px!important}
      .vehicle-delivery-page .info-grid{gap:2px 12px!important;margin-bottom:6px!important}
      .vehicle-delivery-page .info-row{font-size:8.3px!important;padding:1px 0!important}
      .vehicle-delivery-page .notes-box{padding:5px 7px!important;margin-top:5px!important;font-size:8.1px!important;line-height:1.32!important}
      .vehicle-delivery-page .pdf-signature-stamp{margin-top:3mm!important;min-height:16mm!important;gap:6mm!important}
      .vehicle-delivery-page .pdf-signature-stamp .pdf-signature-box,
      .vehicle-delivery-page .pdf-signature-stamp .pdf-stamp-box{min-height:15mm!important}
      .vehicle-delivery-page .pdf-signature-stamp img{max-height:14mm!important;max-width:48mm!important}
      .vehicle-delivery-page .footer{margin-top:1.5mm!important;padding-top:.8mm!important;font-size:6.4px!important}
    </style>`;
  const body = `${deliveryCompactStyles}<div class="page vehicle-delivery-page">
    ${s.showWatermark ? `<div class="watermark">${escapeHtml(s.companyNameEn)}</div>` : ''}
    ${headerHtml(s, 'نموذج خروج وتسليم المركبة', 'VEHICLE EXIT & HANDOVER FORM', data.receiptNumber, data.date, 'background:linear-gradient(135deg,#059669,#047857);', language)}

    <div style="background:#f0fdf4;border:1.5px solid #10b981;border-radius:8px;padding:8px 10px;margin:8px 0;font-size:9px;line-height:1.45;">
      <strong style="color:#047857;">${text("إقرار الخروج والاستلام:", "Exit & handover declaration:")}</strong>
      ${escapeHtml(language === "en" ? data.declarationEn || "I acknowledge that I received the vehicle in the condition stated." : data.declarationAr || "أقرّ أنا الموقّع أدناه بأنني عاينت المركبة واستلمتها من الورشة بالحالة الموضحة.")}
      ${language !== "en" && data.declarationEn ? `<br/><span dir="ltr" style="display:block;text-align:left;color:#334155;margin-top:2px;">${escapeHtml(data.declarationEn)}</span>` : ""}
      ${data.workOrderNumber ? `<br/>${text("أمر العمل المرجعي:", "Reference work order:")} <strong>${escapeHtml(data.workOrderNumber)}</strong>` : ""}
    </div>

    ${data.workflowRequirementOverrideId ? `<div class="notes-box" style="border-color:#b7791f;background:#fffbeb;">${label('استثناء سير عمل موثق؛ الحقول والتواقيع غير المسجلة بقيت فارغة.', 'Documented workflow exception; unrecorded fields and signatures remain blank.')}</div>` : ''}
    ${section('بيانات المركبة', 'Vehicle Information')}
    <div class="info-grid">
      <div class="info-row">${label('نوع المركبة:', 'Vehicle')}<span class="value">${escapeHtml(data.vehicleType)} ${escapeHtml(data.model || '')}</span></div>
      <div class="info-row">${label('سنة الصنع:', 'Year')}<span class="value">${escapeHtml(data.year || '-')}</span></div>
      <div class="info-row">${label('رقم اللوحة:', 'Plate')}<span class="value">${escapeHtml(data.plateNumber)}</span></div>
      <div class="info-row">${label('رقم الهيكل:', 'VIN')}<span class="value">${escapeHtml(data.vin || '-')}</span></div>
      <div class="info-row">${label('اللون:', 'Color')}<span class="value">${escapeHtml(data.color || '-')}</span></div>
      <div class="info-row">${label('قراءة العداد عند التسليم:', 'Mileage Out')}<span class="value">${escapeHtml(data.mileageOut || '-')}</span></div>
      <div class="info-row">${label('حالة المركبة عند الخروج:', 'Exit Condition')}<span class="value">${escapeHtml(data.vehicleCondition || "—")}</span></div>
    </div>

    ${section('بيانات المستلم وعملية الخروج', 'Recipient & Exit Details')}
    <div class="info-grid">
      <div class="info-row">${label('اسم العميل:', 'Customer Name')}<span class="value">${escapeHtml(data.customerName)}</span></div>
      <div class="info-row">${label('هاتف العميل:', 'Phone')}<span class="value">${escapeHtml(data.customerPhone || '-')}</span></div>
      <div class="info-row">${label('صفة المستلم:', 'Recipient Type')}<span class="value">${escapeHtml(recipientType)}</span></div>
      <div class="info-row">${label('اسم المستلم:', 'Receiver')}<span class="value">${escapeHtml((data.receiverName ?? data.customerName) || '—')}</span></div>
      <div class="info-row">${label('هاتف المستلم:', 'Receiver Phone')}<span class="value">${escapeHtml(data.receiverPhone || '-')}</span></div>
      <div class="info-row">${label('رقم هوية المستلم:', 'Receiver ID')}<span class="value">${escapeHtml(data.receiverIdNumber || '-')}</span></div>
      <div class="info-row">${label('العلاقة/الصفة:', 'Relationship')}<span class="value">${escapeHtml(data.receiverRelationship || '-')}</span></div>
      <div class="info-row">${label('تاريخ التسليم:', 'Delivery Date')}<span class="value">${escapeHtml(data.date)}</span></div>
      ${data.time ? `<div class="info-row">${label("وقت التسليم (توقيت عُمان):", "Delivery time (Oman)")}<span class="value" dir="ltr">${escapeHtml(data.time)}</span></div>` : ""}
      <div class="info-row">${label('موظف الخروج:', 'Workshop Representative')}<span class="value">${escapeHtml(data.workshopRepresentative || '-')}</span></div>
    </div>

    ${data.workSummary ? `${section('ملخص الأعمال المنفذة', 'Work Summary')}
    <div class="notes-box" style="white-space:pre-wrap;">${escapeHtml(data.workSummary)}</div>` : ''}

    ${data.partsReplaced ? `${section('القطع المستبدلة', 'Parts Replaced')}
    <div class="notes-box" style="white-space:pre-wrap;">${escapeHtml(data.partsReplaced)}</div>` : ''}

    ${data.warrantyNotes ? `${section('الضمان والملاحظات', 'Warranty & Notes')}
    <div class="notes-box" style="background:#fef3c7;border-color:#f59e0b;white-space:pre-wrap;">${escapeHtml(data.warrantyNotes)}</div>` : ''}

    ${data.satisfactionNotes ? `<div class="notes-box" style="background:#eff6ff;border-color:#3b82f6;white-space:pre-wrap;"><strong>${text("ملاحظات العميل عن الرضا:", "Customer satisfaction notes:")}</strong> ${escapeHtml(data.satisfactionNotes)}</div>` : ''}

    ${data.idPhotoDataUrl ? `
      ${section('صورة هوية المستلم', 'Receiver ID')}
      <div style="text-align:center;margin:6px 0;">
        <img src="${safePdfImageSrc(data.idPhotoDataUrl)}" alt="id" style="max-width:55%;max-height:180px;border:1px solid #ddd;border-radius:8px;" />
      </div>
    ` : ''}

    ${(data.deliveryPhotoUrls || []).length ? `
      ${section('صور المركبة عند الخروج', 'Vehicle Photos at Exit')}
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:5px 0;break-inside:avoid;page-break-inside:avoid;">
        ${(data.deliveryPhotoUrls || []).slice(0, 4).map((url) => `<img src="${safePdfImageSrc(url)}" alt="exit" style="width:100%;height:58px;object-fit:cover;border:1px solid #cbd5e1;border-radius:4px;"/>`).join('')}
      </div>
    ` : ''}

    <div style="margin-top:14px;display:flex;justify-content:space-between;gap:14px;break-inside:avoid;page-break-inside:avoid;">
      <div style="text-align:center;flex:1;">
        ${data.signatureDataUrl ? `<img src="${safePdfImageSrc(data.signatureDataUrl)}" alt="sig" style="max-height:32px;display:block;margin:0 auto 3px;" />` : ''}
        <div style="border-top:1px solid #444;padding-top:4px;font-size:8.5px;color:#444;font-weight:600;">
          ${text("توقيع المستلم", "Receiver Signature")}
        </div>
      </div>
      <div style="text-align:center;flex:1;">
        <div style="border-top:1px solid #444;padding-top:4px;font-size:8.5px;color:#444;font-weight:600;margin-top:16px;">
          ${escapeHtml(data.workshopRepresentative || text("مندوب الورشة", "Workshop Representative"))}
        </div>
      </div>
    </div>

    ${stampSignatureHtml(s, "voucher", language)}
    ${footerHtml(s, language)}
  </div>`;
  return wrapHtml(`${text("محضر تسليم المركبة", "Vehicle Handover")} ${data.receiptNumber}`, getBaseStyles(s), body, language);
}
