// 3 قوالب PDF احترافية خاصة بمنظومة التأمين:
// 1) تقدير المطالبة (Claim Estimate)
// 2) فاتورة ضريبية لشركة التأمين (Tax Invoice with ZATCA-style QR)
// 3) محضر تسليم (Delivery Proof) مع صور التسليم/الرضاء/الهوية والتوقيع
//
// تستخدم القوالب نفس إعدادات الفروع/الشعار/الختم/التوقيع من pdfGenerator.ts
// لضمان توحيد الهوية البصرية مع باقي مستندات النظام.

import {
  getInsuranceTaxInvoiceHtml,
  getTemplateSettingsAsync,
  getTemplateSettings,
  type PdfTemplateSettings,
  type PdfDocumentLanguage,
  pdfLanguageLabel,
} from "./pdfGenerator";
import { buildZatcaQrDataUrl } from "./zatcaQr";
import { renderWithCustomTemplate } from "./printTemplates/resolver";
import { vehicleColorToEn } from "./vehicleColors";
import {
  baseStyles, footerHtml, headerHtml, insuranceBanner, vehicleCard, wrapHtml,
  renderRepairEstimate, type ClaimVehicleInfo,
} from "./insurancePdfLayout";
import { escapeHtml as e } from "./safeHtml";
export type { ClaimVehicleInfo } from "./insurancePdfLayout";
export { escapeHtml } from "./safeHtml";

export interface UplItem {
  description: string;
  quantity: number;
  unit_price: number;
}

export interface ClaimEstimatePayload {
  estimateNumber?: string | null;
  claimNumber: string;
  date: string;
  insuranceCompany: string;
  policyNumber?: string | null;
  policyExpiry?: string | null;
  adjusterName?: string | null;
  adjusterPhone?: string | null;
  incidentDate?: string | null;
  incidentLocation?: string | null;
  incidentDescription?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  vehicle: ClaimVehicleInfo;
  estimationType: "auto" | "lump_sum" | "upl";
  lumpSumAmount?: number;
  uplItems?: UplItem[];
  approvedAmount?: number | null;
  deductibleAmount?: number;
  terms?: string | null;
  notes?: string | null;
  damagePhotos?: string[];
  showEstimateBadge?: boolean;
}

export interface ClaimTaxInvoicePayload {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  claimNumber: string;
  insuranceCompany: string;
  insuranceCompanyVat?: string | null;
  insuranceCompanyCR?: string | null;
  insuranceCompanyAddress?: string | null;
  insuranceCompanyPhone?: string | null;
  insuranceCompanyLogoUrl?: string | null;
  vehicle: ClaimVehicleInfo;
  customerName?: string | null;
  items: { description: string; quantity: number; unit_price: number }[];
  vatRate?: number;
  notes?: string | null;
  lpoNumber?: string | null;
  estimationType?: "auto" | "lump_sum" | "upl" | null;
  verifyUrl?: string | null;
}

export interface ClaimDeliveryPayload {
  claimNumber: string;
  deliveryDate: string;
  insuranceCompany: string;
  vehicle: ClaimVehicleInfo;
  customerName?: string | null;
  receiverName?: string | null;
  receiverIdNumber?: string | null;
  receiverIdPhotoUrl?: string | null;
  deliveryPhotos?: string[];
  satisfactionPhotos?: string[];
  notes?: string | null;
}

function money3(value: number): string {
  return (Number(value) || 0).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function textOrDash(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value).trim();
  return text ? text : "—";
}

function vehicleName(vehicle: ClaimVehicleInfo): string {
  const make = textOrDash(vehicle.make) === "—" ? "" : String(vehicle.make).trim();
  const model = textOrDash(vehicle.model) === "—" ? "" : String(vehicle.model).trim();
  const year = vehicle.year ? String(vehicle.year) : "";
  return [make, model].filter(Boolean).join(" ") + (year ? ` - ${year}` : "") || "—";
}

function referenceInsuranceInvoiceStyles(): string {
  return `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;600;700;800&family=Inter:wght@400;500;600;700;800&display=swap');
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;background:#fff;color:#10213c}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;font-size:10.5px}
    .page{width:210mm;min-height:297mm;margin:0 auto;padding:12mm 12mm 15mm;background:#fff;position:relative;overflow:visible}
    .mono,.num,.money{font-family:'Inter','Noto Sans Arabic',sans-serif;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}
    .top{display:grid;grid-template-columns:58mm 1fr;gap:14mm;align-items:start;margin-top:0;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .invoice-card{width:50mm;background:#0f243e;color:#fff;border-radius:3px;text-align:center;padding:6mm 5mm 3.5mm;box-shadow:0 2px 5px rgba(15,36,62,.18)}
    .invoice-card .ar{font-size:13px;font-weight:700;margin-bottom:2mm}
    .invoice-card .en{font-family:'Inter',sans-serif;font-size:10px;font-weight:700;letter-spacing:.5px;margin-bottom:2mm}
    .invoice-card .no{font-family:'Inter',sans-serif;font-size:23px;font-weight:800;line-height:1}
    .invoice-date{width:50mm;text-align:center;margin-top:3mm;color:#53657f;font-family:'Inter',sans-serif;font-size:11px}
    .company{display:flex;align-items:flex-start;justify-content:flex-end;gap:6mm;text-align:right;padding-top:0;direction:rtl}
    .company-text h1{font-size:18px;line-height:1.2;margin:0 0 1mm;font-weight:800;color:#10213c}
    .company-text .en{font-family:'Inter',sans-serif;font-size:12px;font-weight:700;margin-bottom:3mm}
    .company-text .meta{font-family:'Inter','Noto Sans Arabic',sans-serif;color:#52647f;font-size:9.8px;line-height:1.55}
    .logo-box{width:22mm;height:28mm;display:flex;align-items:flex-start;justify-content:center;border-inline-start:1px solid #cdd6e3;padding-inline-start:4mm}
    .logo-box img{max-width:20mm;max-height:26mm;object-fit:contain}
    .logo-fallback{width:18mm;height:23mm;background:#0f243e;border:2px solid #d9a11e;clip-path:polygon(50% 0,95% 45%,50% 100%,5% 45%);display:block}
    .rule{height:1px;background:#d8dee8;margin:7mm 0 3.5mm}
    .claim-box{border:1px solid #cfd8e6;border-radius:2px;min-height:16mm;display:grid;grid-template-columns:1fr 1fr;align-items:center;padding:2.5mm 4mm;margin-bottom:3mm;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .claim-box .claim{text-align:left;direction:ltr}
    .label{font-family:'Inter','Noto Sans Arabic',sans-serif;text-transform:uppercase;font-size:9px;color:#475b76;font-weight:800;letter-spacing:.25px;margin-bottom:2mm}
    .big-val{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:15px;font-weight:800;color:#10213c}
    .insurance-side{display:flex;align-items:center;justify-content:flex-end;gap:4mm;text-align:center;direction:rtl}
    .insurance-logo{width:18mm;height:18mm;border:1px solid #d8dee8;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#fff;overflow:hidden;color:#0f766e;font-weight:800}
    .insurance-logo img{max-width:16mm;max-height:16mm;object-fit:contain}
    .vehicle-box{border:1px solid #cfd8e6;border-radius:2px;display:grid;grid-template-columns:1fr 1fr 38mm;min-height:25mm;overflow:hidden;margin-bottom:3mm;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .vehicle-cell{padding:4.5mm 4mm 3mm;text-align:center}
    .vehicle-cell.color{text-align:left}
    .vehicle-cell .v{font-size:14px;font-weight:800;color:#10213c}
    .vehicle-cell .sub{font-family:'Inter',sans-serif;font-size:10px;color:#61728a;margin-top:4mm}
    .plate-box{background:#0f243e;color:#fff;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:4mm}
    .plate-no{border:1px solid rgba(255,255,255,.8);min-width:20mm;text-align:center;padding:3mm 4mm;font-family:'Inter',sans-serif;font-size:17px;font-weight:800;margin-bottom:2mm}
    .plate-label{font-family:'Inter','Noto Sans Arabic',sans-serif;font-size:9px;font-weight:800;color:#fff}
    .bill-row{border-top:1px solid #d8dee8;border-bottom:1px solid #d8dee8;display:grid;grid-template-columns:1fr 1fr 1fr 1.25fr;gap:5mm;padding:3.5mm 0;margin:3mm 0 4mm;text-align:center;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .bill-row .cell:last-child{text-align:right}
    .bill-row .v{font-size:12px;font-weight:800;color:#10213c}
    .bill-row .sub{font-size:9px;color:#64748b;margin-top:1.5mm}
    table.items{width:100%;border-collapse:collapse;margin-top:1mm;font-size:10.5px}
    .items thead th{border-bottom:1px solid #d8dee8;padding:0 2mm 2mm;color:#475b76;font-family:'Inter','Noto Sans Arabic',sans-serif;font-weight:800;text-align:right}
    .items thead th.c,.items tbody td.c{text-align:center}
    .items thead th.l,.items tbody td.l{text-align:left}
    .items tbody td{padding:5mm 2mm;border-bottom:1px solid #e3e8f0;vertical-align:top;color:#10213c}
    .items .desc{font-size:12px;font-weight:800;line-height:1.45}
    .items .desc small{display:block;font-family:'Inter',sans-serif;font-size:11px;margin-top:1mm}
    .summary-box{border:1px solid #cfd8e6;border-radius:2px;margin-top:4mm;display:grid;grid-template-columns:1fr 43mm;gap:7mm;padding:3mm 5mm;align-items:center;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .totals{max-width:94mm}
    .total-line{display:grid;grid-template-columns:26mm 1fr 28mm;gap:4mm;align-items:center;padding:2mm 0;color:#31445f}
    .total-line .cur{font-family:'Inter',sans-serif;font-size:10px;font-weight:700}
    .total-line .lbl{text-align:right;font-weight:700;color:#475b76}
    .total-line .amount{font-family:'Inter',sans-serif;text-align:left;font-weight:800;color:#10213c}
    .payable{margin-top:3mm;background:#0f243e;color:#fff;border-radius:2px;display:grid;grid-template-columns:1fr 38mm;align-items:center;padding:5mm 7mm}
    .payable .p-label{text-align:right;font-size:15px;font-weight:800}
    .payable .p-label span{display:block;font-family:'Inter',sans-serif;font-size:10px;margin-top:1mm;font-weight:700}
    .payable .p-amount{font-family:'Inter',sans-serif;font-size:25px;font-weight:800;text-align:left}
    .payable .cur-small{font-size:9px;font-weight:500;margin-top:1mm}
    .qr-box{text-align:center;justify-self:end}
    .qr-frame{border:1px solid #cfd8e6;padding:2mm;background:#fff;width:35mm;height:35mm;display:flex;align-items:center;justify-content:center}
    .qr-frame img{width:30mm;height:30mm;object-fit:contain}
    .qr-caption{font-family:'Inter',sans-serif;color:#66758d;margin-top:2mm;font-size:10px}
    .signatures{display:grid;grid-template-columns:1fr 1.3fr;gap:12mm;align-items:end;margin:6mm 9mm 0;direction:ltr;break-inside:avoid;page-break-inside:avoid}
    .sig-title,.stamp-title{font-size:10.5px;font-weight:800;color:#263b57;margin-bottom:2mm}
    .signature-line{height:19mm;display:flex;align-items:end}
    .signature-line:after{content:"";display:block;width:48mm;border-bottom:1px solid #10213c}
    .signature-line img{max-height:18mm;max-width:48mm;object-fit:contain}
    .stamp-placeholder{border:1px dashed #cbd5e1;border-radius:4px;height:19mm;display:flex;align-items:center;justify-content:center;color:#64748b;font-weight:700;text-align:center;font-size:9.5px;padding:2mm;background:#fff}
    .stamp-placeholder img{max-height:17mm;max-width:62mm;object-fit:contain}
    .legal{text-align:center;color:#42536c;font-size:9px;line-height:1.45;margin:5mm 8mm 0;break-inside:avoid;page-break-inside:avoid}
    .footer{position:static!important;margin-top:4mm;border-top:2px solid #d9a11e;text-align:center;color:#53657f;font-size:9px;padding-top:2mm;font-family:'Inter','Noto Sans Arabic',sans-serif;break-inside:avoid;page-break-inside:avoid}
    @media print{body{background:#fff}.page{margin:0;box-shadow:none;overflow:visible;break-after:auto}.footer{position:static!important}}
  `;
}

function renderReferenceInsuranceInvoice(p: {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  claimNumber: string;
  insuranceCompany: string;
  insuranceCompanyVat?: string | null;
  insuranceCompanyCR?: string | null;
  insuranceCompanyAddress?: string | null;
  insuranceCompanyPhone?: string | null;
  insuranceCompanyLogoUrl?: string | null;
  customerName?: string | null;
  vehicle: ClaimVehicleInfo;
  items: { description: string; quantity: number; unit_price: number }[];
  vatRate?: number;
  notes?: string | null;
  lpoNumber?: string | null;
  qrDataUrl?: string | null;
}, s: PdfTemplateSettings): string {
  const rate = Number.isFinite(Number(p.vatRate)) ? Number(p.vatRate) : (Number(s.vatRate) || 5);
  const rows = (p.items || []).filter((it) => String(it.description || "").trim()).map((it, idx) => {
    const qty = Number(it.quantity) || 0;
    const unit = Number(it.unit_price) || 0;
    const line = Number((qty * unit).toFixed(3));
    return { idx: idx + 1, description: it.description, qty, unit, line };
  });
  const effectiveRows = rows.length ? rows : [{ idx: 1, description: `إصلاح أضرار المركبة - مطالبة ${p.claimNumber}`, qty: 1, unit: 0, line: 0 }];
  const subtotal = Number(effectiveRows.reduce((sum, it) => sum + it.line, 0).toFixed(3));
  const vatAmount = Number((subtotal * (rate / 100)).toFixed(3));
  const total = Number((subtotal + vatAmount).toFixed(3));
  const logo = s.logoUrl ? `<img src="${e(s.logoUrl)}" alt="logo"/>` : `<span class="logo-fallback"></span>`;
  const insuranceLogo = p.insuranceCompanyLogoUrl
    ? `<img src="${e(p.insuranceCompanyLogoUrl)}" alt="insurance logo"/>`
    : "∿";
  const stamp = s.stampEnabled && s.stampOnInvoice && s.stampUrl
    ? `<img src="${e(s.stampUrl)}" alt="stamp"/>`
    : "";
  const signature = s.signatureUrl
    ? `<img src="${e(s.signatureUrl)}" alt="signature"/>`
    : "";
  const itemsHtml = effectiveRows.map((it) => `
    <tr>
      <td class="c mono">${it.idx}</td>
      <td class="desc">${e(it.description)}<small>${e(p.claimNumber)}</small></td>
      <td class="c mono">${money3(it.qty)}</td>
      <td class="l mono">${money3(it.unit)}</td>
      <td class="l mono">${money3(it.line)}</td>
    </tr>
  `).join("");

  const body = `
    <div class="page">
      <div class="top">
        <div>
          <div class="invoice-card">
            <div class="ar">فاتورة ضريبية</div>
            <div class="en">TAX INVOICE</div>
            <div class="no">${e(textOrDash(p.invoiceNumber))}</div>
          </div>
          <div class="invoice-date">${e(textOrDash(p.invoiceDate))}</div>
        </div>
        <div class="company">
          <div class="company-text">
            <h1>${e(s.companyName)}</h1>
            <div class="en">${e(s.companyNameEn)}</div>
            <div class="meta">
              CR: ${e(s.commercialReg)} <span>:</span> السجل التجاري<br/>
              VAT: ${e(s.vatNumber)} <span>:</span> الرقم الضريبي<br/>
              ${e(s.email)} • ${e(s.phone)}<br/>
              ${e(s.address)}
            </div>
          </div>
          <div class="logo-box">${logo}</div>
        </div>
      </div>

      <div class="rule"></div>

      <div class="claim-box">
        <div class="claim">
          <div class="label"># CLAIM</div>
          <div class="big-val">${e(textOrDash(p.claimNumber))}</div>
        </div>
        <div class="insurance-side">
          <div>
            <div class="label">INSURANCE PROVIDER / شركة التأمين</div>
            <div class="big-val">${e(textOrDash(p.insuranceCompany))}</div>
          </div>
          <div class="insurance-logo">${insuranceLogo}</div>
        </div>
      </div>

      <div class="vehicle-box">
        <div class="vehicle-cell color">
          <div class="label">اللون / COLOR</div>
          <div class="v">${e(vehicleColorToEn(p.vehicle.color || "") || textOrDash(p.vehicle.color))}</div>
          <div class="sub">${e(textOrDash(p.lpoNumber))}</div>
        </div>
        <div class="vehicle-cell">
          <div class="label">المركبة / VEHICLE</div>
          <div class="v">${e(vehicleName(p.vehicle))}</div>
          <div class="sub">VIN / رقم الهيكل</div>
          <div class="v mono" style="font-size:12px">${e(textOrDash(p.vehicle.vin))}</div>
        </div>
        <div class="plate-box">
          <div class="plate-no">${e(textOrDash(p.vehicle.plate))}</div>
          <div class="plate-label">PLATE / رقم اللوحة</div>
        </div>
      </div>

      <div class="bill-row">
        <div class="cell">
          <div class="label">تاريخ الاستحقاق / تاريخ الحقاق</div>
          <div class="label">DUE DATE</div>
          <div class="v mono">${e(textOrDash(p.dueDate))}</div>
        </div>
        <div class="cell">
          <div class="label">الرقم التجاري</div>
          <div class="label">COMMERCIAL ID</div>
          <div class="v mono">${e(textOrDash(p.insuranceCompanyCR))}</div>
        </div>
        <div class="cell">
          <div class="label">الرقم الضريبي</div>
          <div class="label">VAT REG / VAT</div>
          <div class="v mono">${e(textOrDash(p.insuranceCompanyVat))}</div>
        </div>
        <div class="cell">
          <div class="label">إلى / BILL TO</div>
          <div class="v">${e(textOrDash(p.insuranceCompany))}</div>
          ${p.customerName ? `<div class="sub">${e(p.customerName)}</div>` : ""}
          ${p.insuranceCompanyAddress ? `<div class="sub">${e(p.insuranceCompanyAddress)}</div>` : ""}
        </div>
      </div>

      <table class="items">
        <thead>
          <tr>
            <th class="c">#</th>
            <th>الوصف / DESCRIPTION</th>
            <th class="c">الكمية / QTY</th>
            <th class="l">الوحدة / RATE</th>
            <th class="l">الإجمالي / TOTAL</th>
          </tr>
        </thead>
        <tbody>${itemsHtml}</tbody>
      </table>

      <div class="summary-box">
        <div class="totals">
          <div class="total-line"><span class="cur">OMR</span><span class="amount">${money3(subtotal)}</span><span class="lbl">Subtotal / المجموع الفرعي</span></div>
          <div class="total-line"><span class="cur">OMR</span><span class="amount">${money3(vatAmount)}</span><span class="lbl">VAT ${money3(rate).replace(".000", "")}% / ضريبة القيمة المضافة</span></div>
          <div class="payable">
            <div class="p-amount">${money3(total)}<div class="cur-small">OMR / ريال عماني</div></div>
            <div class="p-label">الإجمالي المستحق<span>TOTAL PAYABLE</span></div>
          </div>
        </div>
        <div class="qr-box">
          <div class="qr-frame">${p.qrDataUrl ? `<img src="${e(p.qrDataUrl)}" alt="QR"/>` : "QR"}</div>
          <div class="qr-caption">ZATCA TLV QR</div>
        </div>
      </div>

      <div class="signatures">
        <div>
          <div class="sig-title">التوقيع / SIGNATURE</div>
          <div class="signature-line">${signature}</div>
        </div>
        <div>
          <div class="stamp-title">ختم الشركة / COMPANY STAMP</div>
          <div class="stamp-placeholder">${stamp}</div>
        </div>
      </div>

      <div class="footer">${e(s.companyNameEn)} • © ${new Date().getFullYear()} • ${e(s.companyName)}</div>
    </div>
  `;

  return wrapHtml(`Tax Invoice ${p.invoiceNumber}`, referenceInsuranceInvoiceStyles(), body);
}

function stampBlock(s: PdfTemplateSettings, on: boolean) {
  if (!s.stampEnabled || !on || !s.stampUrl) return "";
  return `<div class="signature-area"><div class="sig"><div class="name">التوقيع / Signature</div><div class="area">${s.signatureUrl ? `<img src="${s.signatureUrl}" alt="signature" />` : ""}</div><div class="lbl">${s.responsibleName || "Authorized Signature"}</div></div><div class="sig"><div class="name">ختم الشركة / Company Stamp</div><div class="area"><img src="${s.stampUrl}" alt="stamp" /></div></div></div>`;
}

// ─────────────────────────────────────────────────────────────────
// 1) تقدير المطالبة
// ─────────────────────────────────────────────────────────────────
export function getClaimEstimateHtml(p: ClaimEstimatePayload, language: PdfDocumentLanguage = "ar"): string {
  const s = getTemplateSettings();
  const text = (ar: string, en: string) => pdfLanguageLabel(ar, en, language);
  const upl = p.estimationType === "upl";
  const auto = !upl && p.estimationType !== "lump_sum";
  const badge = !auto && (p.showEstimateBadge ?? true) ? (upl ? "UPL" : "LUMP SUM") : undefined;
  const itemsHeading = upl
    ? text("بنود التقدير (UPL)", "Estimate Items (UPL)")
    : auto
      ? text("تقدير أولي تلقائي / Initial Estimate", "Initial Estimate")
      : text("التقدير الإجمالي (Lump Sum)", "Lump Sum Estimate");
  const lineDescription = auto
    ? text("تقدير أولي تلقائي حسب المبلغ المدخل، ولا يحمل ختم الورشة حتى يتم تحويله إلى UPL أو Lump Sum.", "Initial automatic estimate based on the entered amount. Not stamped until converted to UPL or Lump Sum.")
    : text("تقدير شامل لإصلاح أضرار المركبة بناءً على المعاينة الفنية", "Lump-sum estimation based on technical inspection");
  const items = upl ? p.uplItems : undefined;
  const subtotal = items?.length
    ? items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0)
    : Number(p.lumpSumAmount || 0);
  const deductible = Number(p.deductibleAmount || 0);
  const contact = (name?: string | null, phone?: string | null) => name && phone ? `${name} (${phone})` : name || phone;
  return renderRepairEstimate({
    claimEstimate: true,
    number: p.estimateNumber || p.claimNumber,
    date: p.date,
    title: { ar: "تقدير مطالبة", en: "CLAIM ESTIMATE" },
    company: p.insuranceCompany,
    claim: p.claimNumber,
    policy: p.policyNumber,
    vehicle: language === "en" ? { ...p.vehicle, color: vehicleColorToEn(p.vehicle.color) } : p.vehicle,
    detailsHeading: text("بيانات الحادث / Incident Information", "Incident Information"),
    fields: [
      [text("تاريخ الحادث", "Incident Date"), p.incidentDate],
      [text("موقع الحادث", "Incident Location"), p.incidentLocation],
      [text("انتهاء الوثيقة", "Policy Expiry"), p.policyExpiry],
      [text("المُسوِّي", "Adjuster"), contact(p.adjusterName, p.adjusterPhone)],
      [text("مالك المركبة", "Vehicle Owner"), contact(p.customerName, p.customerPhone)],
    ],
    incident: p.incidentDescription,
    itemsHeading,
    columns: items?.length
      ? ["#", text("البند / Item", "Item"), text("الكمية", "Qty"), text("سعر الوحدة", "Unit Price"), text("الإجمالي", "Total")]
      : [text("الوصف / Description", "Description"), text("الإجمالي / Total", "Total")],
    descriptionColumn: items?.length ? 1 : 0,
    rows: items?.length ? items.map((item, i) => [
      i + 1, item.description, item.quantity, Number(item.unit_price || 0).toFixed(3),
      (Number(item.quantity || 0) * Number(item.unit_price || 0)).toFixed(3),
    ]) : [[lineDescription, `${subtotal.toFixed(3)} OMR`]],
    totals: [
      [text("الإجمالي المقدّر / Estimated", "Estimated"), `${subtotal.toFixed(3)} OMR`],
      [text("التحمّل / Deductible", "Deductible"), deductible > 0 ? `- ${deductible.toFixed(3)}` : null],
      [text("المعتمد من التأمين / Approved", "Approved"), p.approvedAmount != null ? Number(p.approvedAmount).toFixed(3) : null],
      [text("الصافي المستحق / Net Due", "Net Due"), `${(subtotal - deductible).toFixed(3)} OMR`],
    ],
    badge,
    terms: p.terms,
    notes: p.notes,
    signers: badge ? [
      { title: text("المُقدِّر / Estimator", "Estimator"), image: s.signatureUrl, caption: s.responsibleName || text("اسم المسؤول", "Responsible person") },
      { title: text("ختم الورشة / Workshop Stamp", "Workshop Stamp"), image: s.stampUrl, caption: text(s.companyName, s.companyNameEn) },
      { title: text("مندوب التأمين / Insurance Rep", "Insurance Rep"), caption: text("التوقيع والختم", "Signature and stamp") },
    ] : [],
  }, language);
}

// ─────────────────────────────────────────────────────────────────
// 2) فاتورة ضريبية لشركة التأمين (مع QR ZATCA)
//    تصميم Slate موحّد — مستند محاسبي هادئ بلون واحد + رمادي محايد.
//    أنماط الفاتورة معزولة في كتلة CSS خاصة بها ولا تعتمد على baseStyles.
// ─────────────────────────────────────────────────────────────────
export async function getClaimTaxInvoiceHtml(p: ClaimTaxInvoicePayload, language?: PdfDocumentLanguage): Promise<string> {
  const s = await getTemplateSettingsAsync();
  const vatRate = (p.vatRate ?? s.vatRate ?? 5) / 100;

  let subtotal = 0;
  const itemsHtml = p.items
    .map((it, i) => {
      const total = (Number(it.quantity) || 0) * (Number(it.unit_price) || 0);
      subtotal += total;
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="desc">${e(it.description)}</td>
        <td class="qty">${it.quantity}</td>
        <td class="rate">${Number(it.unit_price).toFixed(3)}</td>
        <td class="total">${total.toFixed(3)}</td>
      </tr>`;
    })
    .join("");

  const vatAmount = subtotal * vatRate;
  const total = subtotal + vatAmount;

  // Secure QR — يحتوي رابط مشفّر فقط (لا يكشف رقم/ID الفاتورة)
  const QRCodeLib = (await import("qrcode")).default;
  const verifyUrl = p.verifyUrl && p.verifyUrl.trim().length > 0
    ? p.verifyUrl
    : (typeof window !== "undefined" ? `${window.location.origin}/invoice/view/unknown` : "");
  const qrDataUrl = verifyUrl
    ? await QRCodeLib.toDataURL(verifyUrl, { errorCorrectionLevel: "M", margin: 1, width: 220, color: { dark: "#000000", light: "#FFFFFF" } })
    : await buildZatcaQrDataUrl({
        sellerName: s.companyName,
        vatNumber: s.vatNumber,
        timestamp: new Date(p.invoiceDate).toISOString(),
        total,
        vat: vatAmount,
      });

  return getInsuranceTaxInvoiceHtml({
    docType: "invoice",
    template: "default",
    number: p.invoiceNumber,
    invoiceNumber: p.invoiceNumber,
    issueDate: p.invoiceDate,
    dueDate: p.dueDate || undefined,
    paymentDueDate: p.dueDate || undefined,
    customerName: p.insuranceCompany,
    insuranceCompany: p.insuranceCompany,
    claimNumber: p.claimNumber,
    insuranceCommercialRegistration: p.insuranceCompanyCR || undefined,
    insuranceTaxNumber: p.insuranceCompanyVat || undefined,
    insuranceAddress: p.insuranceCompanyAddress || undefined,
    insurancePhone: p.insuranceCompanyPhone || undefined,
    lpoNumber: p.lpoNumber || undefined,
    vehiclePlate: p.vehicle.plate || undefined,
    vehicleInfo: [
      [p.vehicle.make, p.vehicle.model].filter(Boolean).join(" "),
      p.vehicle.year ? String(p.vehicle.year) : "",
    ].filter(Boolean).join(" - "),
    customFields: [
      { label: "color", value: p.vehicle.color || "" },
      { label: "vin", value: p.vehicle.vin || "" },
      { label: "insurance logo", value: p.insuranceCompanyLogoUrl || "" },
    ],
    items: p.items.map((item) => ({
      description: item.description,
      quantity: Number(item.quantity) || 0,
      unitPrice: Number(item.unit_price) || 0,
      discount: 0,
      tax: Number(p.vatRate ?? s.vatRate ?? 5),
    })),
    subtotal,
    discountTotal: 0,
    taxTotal: vatAmount,
    total,
    notes: p.notes || undefined,
    qrDataUrl,
  }, language);

  const logoBlock = s.logoUrl
    ? `<img src="${s.logoUrl}" alt="logo" class="logo" />`
    : "";

  const stampHtml = (s.stampEnabled && s.stampOnInvoice && s.stampUrl)
    ? `<div class="stamp"><img src="${s.stampUrl}" alt="ختم" /></div>`
    : "";

  const styles = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@300;400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Noto Sans Arabic','Inter','Segoe UI',Tahoma,sans-serif;direction:rtl;color:#1e293b;background:#f8fafc}
    .page{width:210mm;min-height:297mm;margin:8mm auto;background:white;border:1px solid #e2e8f0;position:relative;display:flex;flex-direction:column;padding-bottom:14mm;overflow:visible}
    .mono,.num,.rate,.total,.amount,.plate-text{font-family:'Inter','Noto Sans Arabic',monospace;font-variant-numeric:tabular-nums}

    /* HEADER */
    .header{padding:10mm 12mm 5mm;display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #f1f5f9;gap:14px;break-inside:avoid;page-break-inside:avoid}
    .header .brand h1{font-size:16px;font-weight:700;color:#1e293b;margin-bottom:2px;line-height:1.3}
    .header .brand .en{font-size:10.5px;color:#64748b;font-weight:500;margin-bottom:6px;font-family:'Inter',sans-serif}
    .header .brand .meta{font-size:9px;color:#94a3b8;line-height:1.7}
    .header .logo{max-height:60px;max-width:135px;object-fit:contain;margin-bottom:4px;display:block}
    .badge{text-align:center}
    .badge .box{background:#1e293b;color:#ffffff;padding:10px 18px;border-radius:3px;display:inline-block;min-width:145px}
    .badge .lbl-ar{font-size:9.5px;opacity:0.85;line-height:1.1;margin-bottom:1px;color:#ffffff}
    .badge .lbl-en{font-size:8.5px;opacity:0.75;letter-spacing:0.6px;font-family:Arial,sans-serif;margin-bottom:6px;color:#ffffff}
    .badge .number{font-size:20px;font-weight:700;color:#ffffff;font-family:Arial,sans-serif;display:block;line-height:1.2;unicode-bidi:plaintext;text-align:center}
    .badge .date{font-size:10px;color:#475569;margin-top:5px;font-family:Arial,sans-serif;unicode-bidi:plaintext}

    /* INSURANCE BAR */
    .ins-bar{margin:5mm 12mm 0;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:3px;display:flex;justify-content:space-between;align-items:center;break-inside:avoid;page-break-inside:avoid}
    .ins-bar .left{display:flex;align-items:center;gap:14px}
    .ins-bar .badge-icon{width:52px;height:52px;border-radius:50%;background:#ffffff;display:flex;align-items:center;justify-content:center;font-size:20px;color:#475569;overflow:hidden;border:2px solid #cbd5e1;flex-shrink:0;box-shadow:0 1px 3px rgba(0,0,0,0.08)}
    .ins-bar .badge-icon img{width:100%;height:100%;object-fit:contain;display:block;padding:4px;background:#fff}
    .ins-bar .lbl{font-size:9px;color:#64748b;letter-spacing:0.4px;text-transform:uppercase;margin-bottom:2px;font-family:'Inter',sans-serif}
    .ins-bar .name{font-size:13px;font-weight:700;color:#1e293b}
    .ins-bar .meta{display:flex;gap:24px}
    .ins-bar .meta .col{text-align:right}
    .ins-bar .meta .val{font-size:11.5px;font-weight:600;color:#334155;font-family:'Inter',sans-serif;direction:ltr;text-align:right}

    /* VEHICLE */
    .vehicle{margin:4mm 12mm 0;border:1px solid #e2e8f0;border-radius:3px;display:flex;overflow:hidden;background:white;break-inside:avoid;page-break-inside:avoid}
    .vehicle .plate{background:#1e293b;color:white;padding:10px 14px;display:flex;flex-direction:column;justify-content:center;align-items:center;min-width:130px;gap:4px}
    .vehicle .plate .box{border:1px solid rgba(255,255,255,0.3);border-radius:3px;padding:5px 12px}
    .vehicle .plate .plate-text{font-size:15px;font-weight:700;letter-spacing:2px;direction:ltr}
    .vehicle .plate .cap{font-size:8.5px;opacity:0.75;letter-spacing:0.4px;font-family:'Inter',sans-serif}
    .vehicle .info{flex:1;padding:10px 14px;display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .vehicle .info .cell .k{font-size:9px;color:#64748b;letter-spacing:0.4px;text-transform:uppercase;margin-bottom:3px;font-family:'Inter',sans-serif}
    .vehicle .info .cell .v{font-size:12px;font-weight:700;color:#1e293b}
    .vehicle .info .cell.right{text-align:left}

    /* LPO INLINE */
    .lpo{margin:3mm 12mm 0;padding:7px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:3px;display:flex;justify-content:space-between;align-items:center;font-size:10.5px;break-inside:avoid;page-break-inside:avoid}
    .lpo .k{color:#64748b;font-weight:600}
    .lpo .v{font-family:'Inter',sans-serif;font-weight:700;color:#1e293b;direction:ltr}

    /* BILL TO */
    .billto{margin:4mm 12mm 0;padding-top:4mm;border-top:1px solid #f1f5f9;display:grid;grid-template-columns:1.4fr 1fr 1fr 1fr;gap:14px;break-inside:avoid;page-break-inside:avoid}
    .billto .cell .k{font-size:8.5px;color:#94a3b8;letter-spacing:0.4px;text-transform:uppercase;font-weight:700;margin-bottom:3px;font-family:'Inter',sans-serif}
    .billto .cell .v{font-size:10.5px;color:#334155;font-weight:500}
    .billto .cell.main .v{font-weight:700;color:#1e293b;font-size:11.5px}
    .billto .cell .sub{font-size:10px;color:#94a3b8;margin-top:2px}
    .billto .cell.end{text-align:left}

    /* TABLE */
    .items{margin:5mm 12mm 0;flex:0 1 auto}
    table{width:100%;border-collapse:collapse;font-size:10px}
    thead tr{border-bottom:1px solid #e2e8f0}
    thead th{padding:0 8px 10px;text-align:right;font-size:9px;font-weight:700;color:#94a3b8;letter-spacing:0.5px;text-transform:uppercase;font-family:'Inter',sans-serif}
    thead th.c{text-align:center}
    thead th.l{text-align:left}
    tbody tr{border-bottom:1px solid #f1f5f9}
    tbody td{padding:7px 8px;vertical-align:middle}
    tbody td.num{text-align:center;color:#94a3b8;width:32px;font-size:10.5px}
    tbody td.desc{color:#1e293b;font-weight:500}
    tbody td.qty{text-align:center;color:#475569;width:60px}
    tbody td.rate{text-align:left;color:#475569;width:90px;direction:ltr}
    tbody td.total{text-align:left;color:#1e293b;font-weight:700;width:90px;direction:ltr}

    /* TOTALS + QR */
    .summary{margin:6mm 12mm 0;padding:5mm 8mm;background:#f8fafc;border:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;break-inside:avoid;page-break-inside:avoid}
    .summary .qr{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
    .summary .qr img{width:82px;height:82px;border:1px solid #e2e8f0;padding:3px;background:white}
    .summary .qr .cap{font-size:8.5px;color:#94a3b8;letter-spacing:0.4px;font-family:'Inter',sans-serif}
    .summary .totals{width:275px;display:flex;flex-direction:column;gap:4px}
    .summary .totals .row{display:flex;justify-content:space-between;align-items:center;padding:4px 8px;font-size:10.5px;color:#475569}
    .summary .totals .row .amount{color:#1e293b;font-weight:600}
    .summary .totals .grand{background:#1e293b;color:white;padding:10px 14px;border-radius:3px;display:flex;justify-content:space-between;align-items:center;margin-top:3px}
    .summary .totals .grand .lbl-ar{font-size:11px;font-weight:600;opacity:0.85;line-height:1.2;margin-bottom:2px}
    .summary .totals .grand .lbl-en{font-size:8.5px;opacity:0.6;letter-spacing:0.5px;text-transform:uppercase;font-family:'Inter',sans-serif}
    .summary .totals .grand .val{text-align:left}
    .summary .totals .grand .val .big{font-size:20px;font-weight:700;letter-spacing:0.5px}
    .summary .totals .grand .val .cur{font-size:9.5px;opacity:0.7;font-family:'Inter',sans-serif}

    /* LEGAL FOOTER */
    .legal{padding:4mm 12mm 3mm;text-align:center;font-size:8.8px;color:#94a3b8;line-height:1.5;break-inside:avoid;page-break-inside:avoid}
    .legal strong{color:#475569}
    .footer{position:static!important;margin:0 12mm;text-align:center;font-size:8.5px;color:#8a94a6;border-top:1px solid #f1f5f9;padding-top:2mm;break-inside:avoid;page-break-inside:avoid;clear:both}

    /* STAMP */
    .stamp{position:static!important;margin:5mm 12mm 0;width:90px;opacity:0.92;break-inside:avoid;page-break-inside:avoid}
    .stamp img{max-width:100%;max-height:22mm}

    @media print{body{background:white}.page{margin:0;border:none;overflow:visible}.footer{position:static!important}}
  `;

  const body = `
    <div class="page">

      <!-- HEADER -->
      <div class="header">
        <div class="brand">
          ${logoBlock}
          <h1>${e(s.companyName)}</h1>
          <div class="en">${e(s.companyNameEn)}</div>
          <div class="meta">
            السجل التجاري / CR: ${e(s.commercialReg)}<br/>
            الرقم الضريبي / VAT: ${e(s.vatNumber)}<br/>
            ${e(s.phone)} • ${e(s.email)}<br/>
            ${e(s.address)}
          </div>
        </div>
        <div class="badge">
          <div class="box">
            <div class="lbl-ar">فاتورة ضريبية</div>
            <div class="lbl-en">TAX INVOICE</div>
            <div class="number"><bdi>${e(p.invoiceNumber && p.invoiceNumber.trim() ? p.invoiceNumber : "—")}</bdi></div>
          </div>
          <div class="date"><bdi>${e(p.invoiceDate)}</bdi></div>
        </div>
      </div>

      <!-- INSURANCE -->
      <div class="ins-bar">
        <div class="left">
          <div class="badge-icon">${p.insuranceCompanyLogoUrl ? `<img src="${e(p.insuranceCompanyLogoUrl)}" alt="logo" />` : "◆"}</div>
          <div>
            <div class="lbl">شركة التأمين / Insurance Provider</div>
            <div class="name">${e(p.insuranceCompany)}</div>
          </div>
        </div>
        <div class="meta">
          <div class="col">
            <div class="lbl">CLAIM #</div>
            <div class="val">${e(p.claimNumber)}</div>
          </div>
          ${p.lpoNumber ? `
          <div class="col">
            <div class="lbl">L.P.O</div>
            <div class="val">${e(p.lpoNumber)}</div>
          </div>` : ""}
        </div>
      </div>

      <!-- VEHICLE -->
      <div class="vehicle">
        <div class="plate">
          <div class="box"><span class="plate-text">${e(p.vehicle.plate || "—")}</span></div>
          <div class="cap">رقم اللوحة / PLATE</div>
        </div>
        <div class="info">
          <div class="cell">
            <div class="k">Vehicle / المركبة</div>
            <div class="v">${e([p.vehicle.make, p.vehicle.model].filter(Boolean).join(" ") || "—")}${p.vehicle.year ? ` · ${e(p.vehicle.year)}` : ""}</div>
          </div>
          <div class="cell right">
            <div class="k">Color / اللون</div>
            <div class="v" style="font-family:'Inter',sans-serif">${e(vehicleColorToEn(p.vehicle.color) || "—")}</div>
          </div>
          <div class="cell" style="grid-column:1/-1">
            <div class="k">VIN / رقم الهيكل</div>
            <div class="v mono" style="direction:ltr;font-size:11.5px;text-align:left;font-family:'Inter',sans-serif">${e(p.vehicle.vin || "—")}</div>
          </div>
        </div>
      </div>

      <!-- BILL TO -->
      <div class="billto">
        <div class="cell main">
          <div class="k">بيانات العميل / Bill To</div>
          <div class="v">${e(p.insuranceCompany)}</div>
          ${p.insuranceCompanyAddress ? `<div class="sub">${e(p.insuranceCompanyAddress)}</div>` : ""}
          ${p.customerName ? `<div class="sub">المؤمَّن له: ${e(p.customerName)}</div>` : ""}
        </div>
        <div class="cell">
          <div class="k">Tax Reg / VAT</div>
          <div class="v mono" style="direction:ltr;text-align:right">${e(p.insuranceCompanyVat || "—")}</div>
        </div>
        <div class="cell">
          <div class="k">Commercial ID</div>
          <div class="v mono" style="direction:ltr;text-align:right">${e(p.insuranceCompanyCR || "—")}</div>
        </div>
        <div class="cell end">
          <div class="k">Due Date</div>
          <div class="v mono" style="direction:ltr">${e(p.dueDate || "—")}</div>
          ${p.insuranceCompanyPhone ? `<div class="sub" style="direction:ltr">${e(p.insuranceCompanyPhone)}</div>` : ""}
        </div>
      </div>

      <!-- ITEMS -->
      <div class="items">
        <table>
          <thead>
            <tr>
              <th class="c" style="width:32px">#</th>
              <th>الوصف / Description</th>
              <th class="c" style="width:60px">الكمية / Qty</th>
              <th class="l" style="width:90px">سعر الوحدة / Rate</th>
              <th class="l" style="width:90px">الإجمالي / Total</th>
            </tr>
          </thead>
          <tbody>${itemsHtml}</tbody>
        </table>
      </div>

      <!-- SUMMARY -->
      <div class="summary">
        <div class="qr">
          <img src="${qrDataUrl}" alt="Secure Invoice QR" />
          <div class="cap">امسح للتحقق / Scan to verify</div>
        </div>
        <div class="totals">
          <div class="row">
            <span>المجموع الفرعي / Subtotal</span>
            <span class="amount">${subtotal.toFixed(3)} OMR</span>
          </div>
          <div class="row">
            <span>ضريبة القيمة المضافة / VAT (${(vatRate * 100).toFixed(0)}%)</span>
            <span class="amount">${vatAmount.toFixed(3)} OMR</span>
          </div>
          <div class="grand">
            <div>
              <div class="lbl-ar">الإجمالي المستحق</div>
              <div class="lbl-en">Total Payable</div>
            </div>
            <div class="val">
              <div class="big">${total.toFixed(3)}</div>
              <div class="cur">OMR / ريال عُماني</div>
            </div>
          </div>
        </div>
      </div>

      ${stampHtml}

      ${p.notes ? `<div class="legal"><strong>ملاحظات:</strong> ${e(p.notes)}</div>` : ""}
      <div class="footer">${e(s.companyName)} • ${e(s.companyNameEn)} • © ${new Date().getFullYear()}</div>

    </div>`;

  return wrapHtml(`فاتورة ${p.invoiceNumber}`, styles, body);
}


// ─────────────────────────────────────────────────────────────────
// 3) محضر تسليم
// ─────────────────────────────────────────────────────────────────
export function getClaimDeliveryHtml(p: ClaimDeliveryPayload): string {
  try {
    const custom = renderWithCustomTemplate("delivery_proof", { ...p, ...getTemplateSettings() }, `Delivery ${p.claimNumber}`);
    if (custom) return custom;
  } catch (_error) {
    void _error;
  }
  const s = getTemplateSettings();
  const styles = `${baseStyles(s)}
    .delivery-page{padding:8mm 10mm 12mm!important;font-size:8.4px!important;line-height:1.26!important}
    .delivery-page .header{padding-bottom:5px!important;margin-bottom:6px!important}
    .delivery-page .insurance-banner{padding:6px 9px!important;margin-bottom:6px!important}
    .delivery-page .vehicle-card{padding:6px 9px!important;margin-bottom:6px!important}
    .delivery-page .section-title{font-size:9.2px!important;margin:6px 0 3px!important}
    .delivery-page .info-grid{gap:2px 10px!important;margin-bottom:5px!important}
    .delivery-page .info-row{font-size:8.2px!important;padding:1px 0!important}
    .delivery-page .info-row .label{min-width:88px!important}
    .delivery-page .notes-box{margin-top:5px!important;padding:5px 7px!important;font-size:8px!important;line-height:1.32!important}
    .delivery-page .signature-area{margin-top:5px!important;gap:5px!important}
    .delivery-page .signature-area .sig{padding:4px!important;border-radius:4px!important}
    .delivery-page .signature-area .sig .name{font-size:7px!important;margin-bottom:1px!important}
    .delivery-page .signature-area .sig .area{height:20px!important}
    .delivery-page .signature-area .sig .area img{max-height:18px!important}
    .delivery-page .signature-area .sig .lbl{font-size:6.3px!important;margin-top:1px!important}
    .delivery-page .footer{margin-top:1.5mm!important;padding-top:.8mm!important;font-size:6px!important}
  `;

  const renderPhotoGrid = (photos: string[], label: string) => {
    if (!photos.length) return "";
    return `
      <div class="section-title">${label}</div>
      <div class="photos-grid">
        ${photos.slice(0, 6).map((u, i) => `<div class="ph"><img src="${u}" alt="${label} ${i + 1}" /><div class="cap">${label} ${i + 1}</div></div>`).join("")}
      </div>`;
  };

  const body = `
    <div class="page delivery-page">
      ${s.showWatermark ? `<div class="watermark">DELIVERY</div>` : ""}
      ${headerHtml(s, "محضر تسليم", "DELIVERY PROOF", p.claimNumber, p.deliveryDate)}
      ${insuranceBanner(p.insuranceCompany, p.claimNumber)}
      ${vehicleCard(p.vehicle)}

      <div class="section-title">بيانات المُستلم / Receiver Information</div>
      <div class="info-grid">
        <div class="info-row"><span class="label">اسم المستلم</span><span class="value">${p.receiverName || "—"}</span></div>
        <div class="info-row"><span class="label">رقم الهوية</span><span class="value" style="font-family:'Inter';direction:ltr;text-align:right">${p.receiverIdNumber || "—"}</span></div>
        ${p.customerName ? `<div class="info-row"><span class="label">مالك المركبة</span><span class="value">${p.customerName}</span></div>` : ""}
        <div class="info-row"><span class="label">تاريخ التسليم</span><span class="value">${p.deliveryDate}</span></div>
      </div>

      ${p.receiverIdPhotoUrl ? `
        <div class="section-title">صورة الهوية / ID Photo</div>
        <div style="text-align:center"><img src="${p.receiverIdPhotoUrl}" alt="ID" style="max-width:340px;max-height:200px;border:1px solid #eee;border-radius:8px;padding:4px;background:white"/></div>
      ` : ""}

      ${renderPhotoGrid(p.deliveryPhotos || [], "صور التسليم / Delivery")}
      ${renderPhotoGrid(p.satisfactionPhotos || [], "صور إقرار الرضاء / Satisfaction")}

      ${p.notes ? `<div class="notes-box"><b>ملاحظات التسليم:</b> ${p.notes}</div>` : ""}

      <div class="notes-box" style="margin-top:14px;border-right-color:#0d47a1;background:#e3f2fd;color:#0d47a1">
        <b>إقرار:</b> أُقرّ أنا الموقّع أدناه باستلام المركبة الموصوفة أعلاه بحالتها الظاهرة بعد إتمام أعمال الإصلاح المطلوبة بناءً على مطالبة التأمين رقم <b>${p.claimNumber}</b>،
        وأعفي الورشة من أي مسؤولية عن أعطال أو ملاحظات لاحقة لم تُذكر في هذا المحضر.
      </div>

      <div class="signature-area">
        <div class="sig">
          <div class="name">توقيع المستلم / Receiver Signature</div>
          <div class="area"></div>
          <div class="lbl">${p.receiverName || "—"}</div>
        </div>
        <div class="sig">
          <div class="name">ختم الورشة / Workshop Stamp</div>
          <div class="area">${s.stampUrl ? `<img src="${s.stampUrl}" alt="stamp"/>` : ""}</div>
          <div class="lbl">${s.companyName}</div>
        </div>
        <div class="sig">
          <div class="name">مسؤول التسليم</div>
          <div class="area">${s.signatureUrl ? `<img src="${s.signatureUrl}" alt="signature"/>` : ""}</div>
          <div class="lbl">${s.responsibleName || "—"}</div>
        </div>
      </div>
      ${footerHtml(s)}
    </div>`;
  return wrapHtml(`تسليم ${p.claimNumber}`, styles, body);
}
