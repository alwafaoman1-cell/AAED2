import { type PdfDocumentLanguage, pdfLanguageLabel, pdfLanguageStyles } from "./pdfLanguage";
import { getTemplateSettings, type PdfTemplateSettings } from "./pdfTemplateSettings";
import { escapeHtml as e, safePdfImageSrc } from "./safeHtml";
import { toEnglishDigits } from "./numberUtils";
import { formatDateEnglish } from "./formatters/numberFormat";

export interface ClaimVehicleInfo {
  make?: string | null;
  model?: string | null;
  plate?: string | null;
  year?: number | null;
  color?: string | null;
  vin?: string | null;
}

function adjustColor(hex: string, amount: number): string {
  const num = parseInt(hex.replace("#", ""), 16);
  const r = Math.min(255, Math.max(0, (num >> 16) + amount));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0x00ff) + amount));
  const b = Math.min(255, Math.max(0, (num & 0x0000ff) + amount));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

export function baseStyles(s: PdfTemplateSettings) {
  if (!/^#[\da-f]{6}$/i.test(s.primaryColor)) s = { ...s, primaryColor: "#d4a537" };
  return `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@300;400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;direction:rtl;color:#1a1a2e;background:#f8f9fa;padding:0}
    .page{width:210mm;min-height:297mm;margin:8mm auto;background:white;padding:10mm 12mm 14mm;box-shadow:0 2px 20px rgba(0,0,0,0.1);position:relative;overflow:visible}
    .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid ${s.primaryColor};padding-bottom:10px;margin-bottom:14px;break-inside:avoid;page-break-inside:avoid}
    .company-info h1{font-size:17px;font-weight:700;color:#1a1a2e;margin-bottom:2px}
    .company-info .en-name{font-size:11.5px;color:#444;font-weight:600;margin-bottom:4px;font-family:'Inter',sans-serif}
    .company-info .details{font-size:8.8px;color:#888;line-height:1.55}
    .doc-badge{background:linear-gradient(135deg,${s.primaryColor},${adjustColor(s.primaryColor,-15)});color:white;padding:8px 16px;border-radius:7px;text-align:center;min-width:145px}
    .doc-badge .label-ar{font-size:11px;opacity:0.95;font-weight:600}
    .doc-badge .label-en{font-size:9px;opacity:0.85;font-family:'Inter',sans-serif;text-transform:uppercase;letter-spacing:0.5px}
    .doc-badge .number{font-size:17px;font-weight:700;direction:ltr;font-family:'Inter',sans-serif;margin:3px 0}
    .doc-badge .date{font-size:9.5px;opacity:0.85;font-family:'Inter',sans-serif;direction:ltr}

    .insurance-banner{display:flex;align-items:center;gap:12px;padding:10px 13px;background:linear-gradient(135deg,#0d47a1,#1976d2);color:white;border-radius:9px;margin-bottom:12px;break-inside:avoid;page-break-inside:avoid}
    .insurance-banner .icon{width:42px;height:42px;border-radius:50%;background:rgba(255,255,255,0.18);display:flex;align-items:center;justify-content:center;font-size:22px}
    .insurance-banner .info{flex:1}
    .insurance-banner .info .label{font-size:10px;opacity:0.85;text-transform:uppercase;letter-spacing:0.4px}
    .insurance-banner .info .name{font-size:15px;font-weight:700;margin-top:2px}
    .insurance-banner .meta{text-align:left;font-size:11px;line-height:1.6;direction:ltr}

    .vehicle-card{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:#fff8e1;border:2px solid #ffd54f;border-radius:9px;margin-bottom:12px;break-inside:avoid;page-break-inside:avoid}
    .vehicle-card .left{flex:1}
    .vehicle-card .left .lbl{font-size:10px;color:#8a6d3b;text-transform:uppercase;letter-spacing:0.4px}
    .vehicle-card .left .val{font-size:15px;font-weight:700;color:#5d4037;margin-top:2px}
    .vehicle-card .right{display:grid;grid-template-columns:auto auto;gap:4px 16px;font-size:11.5px;color:#5d4037}
    .vehicle-card .right .k{color:#8a6d3b}
    .vehicle-card .right .v{font-weight:600}
    .vehicle-plate{display:inline-block;padding:5px 14px;background:white;border:2px solid #5d4037;border-radius:6px;font-family:'Inter',monospace;font-weight:700;font-size:15px;letter-spacing:1px;direction:ltr}

    .section-title{font-size:12.5px;font-weight:600;color:${s.primaryColor};border-right:3px solid ${s.primaryColor};padding-right:9px;margin:14px 0 8px 0;break-after:avoid;page-break-after:avoid}
    .info-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px 22px;margin-bottom:12px}
    .info-row{display:flex;gap:8px;font-size:11.5px;padding:3px 0}
    .info-row .label{color:#888;min-width:120px;font-weight:500}
    .info-row .value{color:#1a1a2e;font-weight:600;flex:1}

    table{width:100%;border-collapse:collapse;margin:9px 0;font-size:11px;page-break-inside:auto}
    thead{display:table-header-group}
    tfoot{display:table-footer-group}
    tr,td,th{page-break-inside:avoid;break-inside:avoid}
    thead th{background:#1a1a2e;color:white;padding:7px 8px;text-align:right;font-weight:600;font-size:10px}
    thead th:first-child{border-radius:0 6px 6px 0}
    thead th:last-child{border-radius:6px 0 0 6px}
    tbody td{padding:7px 8px;border-bottom:1px solid #eee}

    .totals-box{margin-top:12px;margin-right:auto;width:300px;border:2px solid #eee;border-radius:8px;overflow:hidden;break-inside:avoid;page-break-inside:avoid}
    .totals-row{display:flex;justify-content:space-between;align-items:center;padding:7px 14px;font-size:11.5px}
    .totals-row:not(:last-child){border-bottom:1px solid #eee}
    .totals-row .amount{font-family:'Inter',sans-serif;font-weight:600;direction:ltr}
    .totals-row.total{background:linear-gradient(135deg,${s.primaryColor},${adjustColor(s.primaryColor,-15)});color:white;font-weight:700;font-size:13.5px}

    .qr-area{display:flex;justify-content:space-between;align-items:flex-end;margin-top:14px;gap:16px;break-inside:avoid;page-break-inside:avoid}
    .qr-area .qr-img{width:120px;height:120px;border:1px solid #eee;padding:4px;background:white}
    .qr-area .legal{font-size:9.5px;color:#777;line-height:1.7;flex:1}
    .qr-area .legal strong{color:#333}

    .photos-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}
    .photos-grid .ph{position:relative;border:1px solid #eee;border-radius:6px;overflow:hidden;aspect-ratio:4/3;background:#f8f8f8}
    .photos-grid .ph img{width:100%;height:100%;object-fit:cover;display:block}
    .photos-grid .ph .cap{position:absolute;bottom:0;left:0;right:0;background:rgba(0,0,0,0.55);color:white;padding:3px 6px;font-size:9px;text-align:center}

    .signature-area{margin-top:6px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;break-inside:avoid;page-break-inside:avoid}
    .signature-area .sig{border:1px dashed #bbb;border-radius:5px;padding:4px;text-align:center;min-width:0}
    .signature-area .sig .name{font-size:7.6px;font-weight:600;margin-bottom:2px;color:#333}
    .signature-area .sig .area{height:24px;display:flex;align-items:center;justify-content:center}
    .signature-area .sig .area img{max-height:22px;max-width:100%;object-fit:contain}
    .signature-area .sig .lbl{font-size:6.8px;color:#777;margin-top:2px}

    .notes-box{margin-top:9px;padding:7px 10px;background:#f8f9fa;border-radius:6px;border-right:3px solid ${s.primaryColor};font-size:9px;color:#555;line-height:1.5}
    .footer{position:static!important;margin-top:2mm;text-align:center;font-size:6.5px;color:#8a94a6;border-top:1px solid #e5e7eb;padding-top:1mm;line-height:1.25;break-inside:avoid;page-break-inside:avoid;clear:both}
    .watermark{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-size:78px;font-weight:700;color:rgba(13,71,161,0.05);pointer-events:none;white-space:nowrap;font-family:'Inter',sans-serif}
    .stamp-bottom-right{position:static!important;margin-top:4mm;width:auto;opacity:0.92;text-align:center;break-inside:avoid;page-break-inside:avoid;clear:both}
    .stamp-bottom-right img{max-width:52mm;max-height:16mm;object-fit:contain}
    .estimation-badge{display:flex;justify-content:center;margin-top:14px}
    .estimation-badge span{display:inline-block;padding:6px 28px;border:3px solid #0d47a1;color:#0d47a1;font-size:20pt;font-weight:900;letter-spacing:5px;direction:ltr;border-radius:6px;background:rgba(13,71,161,0.04)}

    @media print{body{background:white;padding:0}.page{margin:0;box-shadow:none;width:210mm;min-height:297mm;overflow:visible;break-after:page;page-break-after:always}.page:last-child{break-after:auto;page-break-after:auto}}
  `;
}

export function wrapHtml(title: string, styles: string, body: string, language?: PdfDocumentLanguage) {
  return `<!DOCTYPE html><html lang="${language === "en" ? "en" : "ar"}" dir="${language === "en" ? "ltr" : "rtl"}"><head><meta charset="UTF-8"/><title>${e(toEnglishDigits(title))}</title><style>${styles}${pdfLanguageStyles(language)}</style></head><body>${toEnglishDigits(body)}</body></html>`;
}

export function headerHtml(s: PdfTemplateSettings, labelAr: string, labelEn: string, num: string, date: string, language?: PdfDocumentLanguage) {
  const logo = s.logoUrl
    ? `<img src="${safePdfImageSrc(s.logoUrl)}" alt="logo" style="max-height:62px;max-width:140px;object-fit:contain;margin-bottom:8px;display:block;" />`
    : "";
  return `
    <div class="header">
      <div class="company-info">
        ${logo}
        <h1>${e(language === "en" ? s.companyNameEn : s.companyName)}</h1>
        ${language === "en" ? "" : `<div class="en-name">${e(s.companyNameEn)}</div>`}
        <div class="details">
          ${pdfLanguageLabel("السجل التجاري / CR:", "CR:", language)} ${e(s.commercialReg)}<br/>
          ${pdfLanguageLabel("الرقم الضريبي / VAT:", "VAT:", language)} ${e(s.vatNumber)}<br/>
          ${e(s.phone)} • ${e(s.email)}<br/>
          ${e(language === "en" ? (s.addressEn || "") : s.address)}
        </div>
      </div>
      <div class="doc-badge">
        ${language === "en" ? "" : `<div class="label-ar">${e(labelAr)}</div>`}
        <div class="label-en">${e(labelEn)}</div>
        <div class="number">${e(num)}</div>
        <div class="date">${e(date)}</div>
      </div>
    </div>`;
}

export function insuranceBanner(insuranceCompany: string, claimNumber: string, policyNumber?: string | null, language?: PdfDocumentLanguage) {
  return `
    <div class="insurance-banner">
      <div class="icon">🛡️</div>
      <div class="info">
        <div class="label">${pdfLanguageLabel("شركة التأمين / Insurance Provider", "Insurance Provider", language)}</div>
        <div class="name">${e(insuranceCompany)}</div>
      </div>
      <div class="meta">
        ${claimNumber ? `<div>Claim #: <b>${e(claimNumber)}</b></div>` : ""}
        ${policyNumber ? `<div>Policy: <b>${e(policyNumber)}</b></div>` : ""}
      </div>
    </div>`;
}

export function vehicleCard(v: ClaimVehicleInfo, language?: PdfDocumentLanguage) {
  const title = [v.make, v.model].filter(Boolean).join(" ") || "—";
  return `
    <div class="vehicle-card">
      <div class="left">
        <div class="lbl">${pdfLanguageLabel("المركبة / Vehicle", "Vehicle", language)}</div>
        <div class="val">${e(title)} ${v.year ? `· ${e(v.year)}` : ""}</div>
        ${v.color ? `<div style="margin-top:4px;font-size:11px;color:#8a6d3b">${pdfLanguageLabel("اللون:", "Color:", language)} <b>${e(v.color)}</b></div>` : ""}
        ${v.vin ? `<div style="margin-top:2px;font-size:10px;color:#8a6d3b;direction:ltr;text-align:right">VIN: <b>${e(v.vin)}</b></div>` : ""}
      </div>
      <div class="right">
        <div class="k">${pdfLanguageLabel("رقم اللوحة", "Plate Number", language)}</div>
        <div class="v"><span class="vehicle-plate">${e(v.plate || "—")}</span></div>
      </div>
    </div>`;
}


export function footerHtml(s: PdfTemplateSettings, language?: PdfDocumentLanguage) {
  return `<div class="footer">${language === "en" ? "" : `${e(s.companyName)} • `}${e(s.companyNameEn)} • © ${new Date().getFullYear()}</div>`;
}

function estimateStyles(s: PdfTemplateSettings, pageClass: string, signerCount: number) {
  const styles = `${baseStyles(s)}
    .${pageClass}{padding:8mm 10mm 9mm;display:flex;flex-direction:column;min-height:297mm;color:#0f172a;font-size:11.5px;font-weight:500;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision}
    .${pageClass} .header{padding-bottom:6px;margin-bottom:7px;border-bottom-width:2px;align-items:flex-start}
    .${pageClass} .company-info h1{font-size:17px;line-height:1.15;margin-bottom:1px;color:#111827}
    .${pageClass} .company-info .en-name{font-size:12px;line-height:1.2;margin-bottom:2px;color:#111827;font-weight:700}
    .${pageClass} .company-info .details{font-size:9.3px;line-height:1.35;color:#374151;font-weight:500}
    .${pageClass} .doc-badge{min-width:215px;max-width:45%;flex-shrink:0;padding:7px 13px;border-radius:5px}
    .${pageClass} .doc-badge .number{font:700 15.5px/1.4 Arial,sans-serif;margin:1px 0;letter-spacing:0}
    .${pageClass}:not([data-long-number]) .doc-badge .number{white-space:nowrap}
    .${pageClass} .doc-badge .label-ar{font-size:10.7px}
    .${pageClass} .doc-badge .label-en,.${pageClass} .doc-badge .date{font-size:9px}
    .${pageClass} .insurance-banner{padding:7px 10px;margin-bottom:7px;border-radius:6px}
    .${pageClass} .insurance-banner .icon{width:28px;height:28px;font-size:15px}
    .${pageClass} .insurance-banner .info .name{font-size:14.5px;line-height:1.2}
    .${pageClass} .insurance-banner .info .label,.${pageClass} .insurance-banner .meta{font-size:10px;line-height:1.35}
    .${pageClass} .vehicle-card{padding:7px 10px;margin-bottom:7px;border-radius:6px}
    .${pageClass} .vehicle-card .left .lbl{font-size:10px}
    .${pageClass} .vehicle-card .left .val{font-size:14px;line-height:1.2}
    .${pageClass} .vehicle-card .right{font-size:10.6px;gap:2px 10px}
    .${pageClass} .vehicle-plate{padding:3px 10px;font-size:13.5px;border-width:1px;border-radius:4px}
    .${pageClass} .section-title{font-size:12.5px;margin:7px 0 4px;padding-right:7px;border-right-width:2px;color:#b98111}
    .${pageClass} .info-grid{gap:2px 14px;margin-bottom:6px}
    .${pageClass} .info-row{font-size:10.8px;padding:1px 0;gap:5px}
    .${pageClass} .info-row .label{min-width:85px;color:#475569}
    .${pageClass} table{font-size:13px;margin:4px 0;line-height:1.3;color:#0f172a}
    .${pageClass} thead th{padding:5px 6px;font-size:10px;font-weight:800}
    .${pageClass} tbody td{padding:5px 6px;color:#111827}
    .${pageClass} .totals-box{margin-top:6px;width:348px;border-width:1px;border-radius:5px}
    .${pageClass} .totals-row{padding:5px 10px;font-size:10.8px}
    .${pageClass} .totals-row.total{font-size:12px}
    .${pageClass} .estimation-badge{margin-top:7px}
    .${pageClass} .estimation-badge span{padding:4px 18px;border-width:2px;font-size:16pt;letter-spacing:4px;border-radius:4px}
    .${pageClass} .notes-box{margin-top:8px;padding:6px 8px;font-size:10px;line-height:1.5;border-right-width:2px;border-radius:5px;color:#334155}
    .${pageClass} .signature-area{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:9px;direction:ltr}
    .${pageClass} .signature-area .sig{padding:5px;border-radius:5px;direction:rtl;min-width:0}
    .${pageClass} .signature-area .sig .name{font-size:10px;margin-bottom:3px;color:#111827}
    .${pageClass} .signature-area .sig .area{height:30px}
    .${pageClass} .signature-area .sig .area img{max-height:28px}
    .${pageClass} .signature-area .sig .lbl{font-size:7.5px;margin-top:2px}
    .${pageClass} .footer{margin-top:auto;padding-top:1.5mm;font-size:7px}
    html .page.${pageClass} .footer{margin-top:2mm!important;min-height:5mm!important}
    .${pageClass} .signature-area{row-gap:0!important}
    .${pageClass} .signature-area > .closing{grid-column:1/-1}
    .${pageClass} > *{flex-shrink:0;overflow-wrap:anywhere}
    .${pageClass} .continuation{display:none}
    .${pageClass}[data-pdf-continuation] .continuation{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:2px solid currentColor;margin-bottom:10px;padding-bottom:6px}
    .${pageClass} .continuation > bdi,.${pageClass} .continuation > span{white-space:nowrap}
    .${pageClass} .continuation > strong{max-width:65%}
    .${pageClass} .desc:first-child{width:75%}
    .${pageClass} table :is(td,th):not(.desc){text-align:center}
    .${pageClass} td:not(.desc){direction:ltr;overflow-wrap:normal}
    .${pageClass} td:last-child{font-weight:700}
    .${pageClass} .desc{width:35%;white-space:pre-wrap}
    .${pageClass} .totals-row.total .bi .en{color:#fff}
    .${pageClass} .totals-row{gap:8px}
    .${pageClass} .totals-row :is(.amount,.bi){white-space:nowrap}
    .${pageClass} .notes-box{white-space:pre-wrap}
    .${pageClass} .estimate-term{display:flex;gap:6px}
    .${pageClass} .pdf-signature-stamp{display:grid;grid-template-columns:1fr 1fr;gap:7mm;margin-top:2mm;text-align:center;break-inside:avoid}
    .${pageClass} .pdf-signature-stamp img{max-width:56mm;max-height:16mm;object-fit:contain}
    .${pageClass} .pdf-signature-line{height:12mm;border-bottom:1px solid #10213c}
    @media print{.${pageClass}{padding:8mm 10mm 9mm;min-height:297mm;break-after:auto;page-break-after:auto}}
  `;
  // Fixed A4 pagination and global signature sizing can exhaust this column's
  // flex space. A clipped flex item otherwise has a zero automatic minimum and
  // can hide every amount. Keep summaries at content size;
  // the shared paginator can move content to another page instead of losing it.
  const financialSummaryStyles = `
    .${pageClass} > .header{flex-shrink:0}
    .${pageClass} .estimation-badge span{font-family:Arial,sans-serif;line-height:1.4;white-space:nowrap}
    .${pageClass} .vehicle-plate{white-space:nowrap;line-height:1.5}
    .${pageClass} > .totals-box{flex:0 0 auto;min-height:min-content;overflow:visible}
    .${pageClass} > .signature-area{grid-template-columns:repeat(${signerCount || 3},minmax(0,1fr))!important}
  `;
  return styles + financialSummaryStyles;
}

type Field = [label: string, value?: string | null];
type Signature = { title: string; image?: string; caption?: string };

interface RepairEstimateDocument {
  number: string;
  date: string;
  title: { ar: string; en: string };
  company?: string | null;
  claim?: string | null;
  policy?: string | null;
  vehicle: ClaimVehicleInfo;
  detailsHeading: string;
  fields: Field[];
  incident?: string | null;
  itemsHeading: string;
  columns: string[];
  descriptionColumn: number;
  rows: (string | number)[][];
  totals: Field[];
  terms?: string | null;
  notes?: string | null;
  badge?: string;
  signers: Signature[];
  /** Only the existing settings-aware signature/stamp helper can supply this markup. */
  stampHtml?: string;
  claimEstimate?: boolean;
}

/** One layout. The adapters own their business-specific arithmetic and pass plain text. */
export function renderRepairEstimate(doc: RepairEstimateDocument, language: PdfDocumentLanguage = "ar"): string {
  const s = getTemplateSettings();
  const text = (ar: string, en: string) => pdfLanguageLabel(ar, en, language);
  const pageClass = doc.claimEstimate ? "claim-estimate-page" : "insurance-estimate-page";
  // Some older entry points already supply a localized date. Do not parse DD/MM/YYYY as US dates.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(doc.date) ? formatDateEnglish(doc.date, { timeZone: "UTC" }) : doc.date;
  const fields = doc.fields.filter(([, value]) => value).map(([label, value]) => `
    <div class="info-row"><span class="label">${e(label)}</span><span class="value" dir="auto">${e(value)}</span></div>`).join("");
  const rows = doc.rows.map(row => `<tr>${row.map((value, column) =>
    `<td${column === doc.descriptionColumn ? ' class="desc" dir="auto"' : ''}>${e(value)}</td>`
  ).join("")}</tr>`).join("");
  const amounts = doc.totals.filter(([, amount]) => amount);
  const terms = doc.terms?.split(/\r?\n/).filter(line => line.trim()).map(line =>
    `<div class="estimate-term" dir="auto"><span class="estimate-bullet">•</span><span>${e(line)}</span></div>`
  ).join("");
  const termsBlock = terms ? `<div class="notes-box"><strong>${text("شروط التقدير", "Estimate Terms")}</strong>${terms}</div>` : "";
  const footer = footerHtml(s, language);
  // The paginator moves each top-level block separately. Keep the footer with
  // the last substantive block so that it can never occupy a page by itself.
  const totals = `<div class="totals-box" data-pdf-keep-together>
    ${amounts.map(([label, amount], i) => `<div class="totals-row${i === amounts.length - 1 ? " total" : ""}"><span class="bi"><span class="${language}">${e(label)}</span></span><span class="amount">${e(amount)}</span></div>`).join("")}
  </div>`;
  const notes = doc.notes ? `<div class="notes-box"><b>${text("ملاحظات:", "Notes:")}</b> ${e(doc.notes)}</div>` : "";
  const withFooter = (block: string) => `<div data-pdf-keep-together>${block}${footer}</div>`;
  const body = `
    <div class="page ${pageClass}" data-pdf-fixed-form="repair-estimate"${doc.number?.length > 20 ? " data-long-number" : ""}>
      ${s.showWatermark ? `<div class="watermark" data-pdf-flow-decoration>ESTIMATE</div>` : ""}
      <div class="continuation" data-pdf-continuation-header>
        <strong>${e(text(doc.title.ar, doc.title.en))} <bdi dir="ltr">${e(doc.number)}</bdi></strong>
        <bdi dir="ltr">${e(doc.vehicle.plate)}</bdi>
        <span>${text("صفحة", "Page")} <span data-pdf-page-number>1</span></span>
      </div>
      ${headerHtml(s, doc.title.ar, doc.title.en, doc.number, date, language)}
      ${doc.company || doc.claim || doc.policy ? insuranceBanner(doc.company || "—", doc.claim || "", doc.policy, language) : ""}
      ${vehicleCard(doc.vehicle, language)}
      ${fields ? `<div class="section-title">${e(doc.detailsHeading)}</div><div class="info-grid">${fields}</div>` : ""}
      ${doc.incident ? `<div class="notes-box"><b>${text("وصف الحادث:", "Incident Description:")}</b> ${e(doc.incident)}</div>` : ""}
      <div class="section-title">${e(doc.itemsHeading)}</div>
      <table>
        <thead><tr>${doc.columns.map((label, i) => `<th${i === doc.descriptionColumn ? ' class="desc"' : ''}>${e(label)}</th>`).join("")}</tr></thead>
        <tbody>${rows || `<tr><td colspan="${doc.columns.length}">${text("لا توجد بنود", "No items")}</td></tr>`}</tbody>
      </table>
      ${doc.signers.length || notes || termsBlock ? totals : withFooter(totals)}
      ${doc.badge ? `<div class="estimation-badge"><span>${e(doc.badge)}</span></div>` : ""}
      ${termsBlock && !doc.signers.length && !notes ? withFooter(termsBlock) : termsBlock}
      ${notes && !doc.signers.length ? withFooter(notes) : notes}
      ${doc.signers.length ? `<div class="signature-area" data-pdf-keep-together>
        ${doc.signers.map(signer => `<div class="sig">
          <div class="name">${e(signer.title)}</div>
          <div class="area">${signer.image ? `<img src="${safePdfImageSrc(signer.image)}" alt="${e(signer.title)}"/>` : ""}</div>
          <div class="lbl">${e(signer.caption)}</div>
        </div>`).join("")}
        <div class="closing" dir="${language === "ar" ? "rtl" : "ltr"}">${doc.stampHtml || ""}${footer}</div>
      </div>` : ""}
    </div>`;
  return wrapHtml(`${text(doc.title.ar, doc.title.en)} ${doc.number}`, estimateStyles(s, pageClass, doc.signers.length), body, language);
}
