import type { PortalDeliveryDocument } from "@/lib/portalDelivery";
import { escapeHtml as esc } from "@/lib/safeHtml";
import { workshopDateTime } from "@/lib/workshopDateTime";

export const deliveryConfirmationText = {
  ar: "أؤكد أنني استلمت المركبة وراجعت حالتها والشروط والملاحظات، وأن بيانات المستلم صحيحة. أوافق على حفظ بياناتي وتوقيعي وما أرفقته في مستند تأكيد التسليم.",
  en: "I confirm that I received the vehicle, reviewed its condition, terms and notes, and that the recipient details are correct. I agree to save my details, signature and any ID attached to the delivery confirmation.",
} as const;

function localImage(src: string, format: "png" | "jpeg") {
  // An acknowledgement is self-contained. Never let the iframe resolve a URL
  // supplied as an identity attachment or signature, including an SVG.
  const prefix = `data:image/${format};base64,`;
  if (typeof src !== "string" || !src.startsWith(prefix) || src.length > 600_000) throw new Error("INVALID_DELIVERY_IMAGE");
  const encoded = src.slice(prefix.length);
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("INVALID_DELIVERY_IMAGE");
  return src;
}

function clock(value: string) {
  const { date, time } = workshopDateTime(value);
  return date ? `${date}  ·  ${time}` : "—";
}

// Keep long remarks in small, individually pageable blocks. A single tall
// indivisible paragraph would otherwise let the canvas cut through its text.
function paragraphs(value: string) {
  const chunks: string[] = [];
  let chunk = "", lines = 1;
  for (const word of value.match(/\S{1,480}|[^\S\n]{1,480}|\n/gu) || []) {
    if (chunk && (chunk.length + word.length > 480 || lines > 10)) {
      chunks.push(chunk);
      chunk = "";
      lines = 1;
    }
    if (word === "\n") lines++;
    chunk += word;
  }
  return [...chunks, chunk];
}

const styles = `
  @page{size:A4 portrait;margin:0}
  *{box-sizing:border-box}
  body,h1,h2,p,figure{margin:0}
  body{background:white}
  .page{margin:0 auto;padding:12mm;width:210mm;min-height:297mm;background:white;color:#17283e;font:13px/1.5 Arial,Tahoma,sans-serif;overflow-wrap:anywhere}
  .page [data-pdf-keep-together]{break-inside:avoid;page-break-inside:avoid}
  .mast,.page[data-pdf-continuation]>.repeat{display:flex;align-items:center;justify-content:space-between;gap:5mm;padding-bottom:3mm;border-bottom:2px solid #ad7b22;margin-bottom:3mm}
  .repeat{display:none}
  .repeat bdi{flex:0 0 40mm;text-align:center}
  .repeat span{flex:0 0 25mm;text-align:end;white-space:nowrap}
  .page h1{font-size:22px!important;line-height:1.35}
  .page h2{font-size:14px!important;margin-bottom:1.5mm}
  .muted,.field span,.reference span{font-size:11.5px;color:#52657a}
  .reference{flex:0 0 51mm;text-align:end}
  .reference strong{display:block;color:#123e4c;font-size:19px}
  .page[dir=rtl] .reference strong{text-align:left}
  .fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2.5mm 4mm;padding:3mm;background:#f2f5f8;border-radius:6px;margin-bottom:3mm}
  .field span,.field bdi{display:block}
  .field bdi{font-weight:700}
  .page[dir=rtl] .field bdi{text-align:right}
  .page[dir=ltr] .field bdi{text-align:left}
  .detail{display:grid;grid-template-columns:41mm minmax(0,1fr);gap:3mm;padding:1.7mm 0;border-bottom:1px solid #dae1e8}
  .detail p,.terms p{white-space:pre-wrap}
  .terms{padding:3mm;margin:3mm 0;background:#fbf8ef;border-inline-start:3px solid #ad7b22}
  .recipient{margin-top:3mm}
  .signature{display:flex;align-items:center;justify-content:space-between;gap:3mm;border-bottom:1px solid #d5dde6;padding-bottom:2mm}
  .signature strong,.signature bdi{display:block}
  .signature img{display:block;width:auto;max-height:19mm}
  .signature .ink{max-width:65mm}
  .attachments{padding-top:3mm}
  .cards{display:flex;align-items:center;justify-content:center;gap:4mm}
  .cards figure{flex:1;min-width:0;text-align:center}
  .cards img{display:block;margin:0 auto;max-width:100%;width:auto;height:auto;max-height:67mm}
  .confidential{margin-top:2.5mm;text-align:center;color:#52657a;font-size:11px}
`;

/** The customer's signed acknowledgement supplements the existing workshop
 * handover. Render only the frozen confirmation supplied by the protected RPC. */
export function buildPortalDeliveryDocument(document: PortalDeliveryDocument, language: "ar" | "en"): string {
  if (!Array.isArray(document.identity_images) || document.identity_images.length > 2) throw new Error("INVALID_DELIVERY_IMAGE");
  const text = (ar: string, en: string) => language === "en" ? en : ar;
  const title = text("تأكيد استلام المركبة النهائي", "Final vehicle delivery confirmation");
  const number = esc(document.receipt_number);
  const field = (label: string, value: string | null, direction = "auto") =>
    `<div class="field"><span>${label}</span><bdi dir="${direction}">${esc(value === "" ? "—" : value ?? "—")}</bdi></div>`;
  const detail = (label: string, value: string | null, terms = false) =>
    paragraphs(value || "—").map((part, index) => `<section class="${terms ? "terms" : "detail"}" data-pdf-keep-together>
      <strong>${label}${index ? text(" (تابع)", " (continued)") : ""}</strong><p dir="auto">${esc(part)}</p></section>`).join("");
  const signature = localImage(document.signature_data_url, "png");
  const cards = document.identity_images.map((src, i) =>
    `<figure><img src="${localImage(src, "jpeg")}" alt="${text("بطاقة الهوية الوطنية", "National ID")} ${i + 1}"></figure>`).join("");
  const declaration = language === "en" ? document.declaration_en : document.declaration_ar;
  const signedLanguage = document.signed_language === "ar" ? text("العربية", "Arabic") : text("الإنجليزية", "English");

  return `<!doctype html><html lang="${language}" dir="${text("rtl", "ltr")}">
  <head><meta charset="utf-8"><title>${title} · ${number}</title><style>${styles}</style></head>
  <body><main class="page" dir="${text("rtl", "ltr")}" data-pdf-fixed-form="delivery-confirmation">
    <header class="repeat" data-pdf-continuation-header>
      <strong>${title}</strong><bdi dir="ltr">${number}</bdi>
      <span>${text("صفحة", "Page")} <b data-pdf-page-number></b></span>
    </header>
    <header class="mast" data-pdf-keep-together>
      <div><h1>${title}</h1><p class="muted">${text("إقرار المستلم المرفق بمحضر الورشة الأصلي", "Recipient acknowledgement attached to the original workshop handover")}</p></div>
      <div class="reference"><span>${text("رقم التسليم", "Handover number")}</span><strong dir="ltr">${number}</strong></div>
    </header>
    <section class="fields" data-pdf-keep-together>
      ${field(text("المركبة", "Vehicle"), document.vehicle)}
      ${field(text("رقم اللوحة", "Plate"), document.plate, "ltr")}
      ${field(text("رقم الدخول", "Entry number"), document.entry_number, "ltr")}
      ${field(text("التسليم بتوقيت عُمان", "Delivery in Oman time"), clock(document.delivered_at), "ltr")}
      ${field(text("قراءة العداد عند التسليم (كم)", "Odometer at delivery (km)"), document.mileage_out)}
      ${field(text("ممثل الورشة", "Workshop representative"), document.workshop_representative)}
    </section>
    ${detail(text("حالة المركبة", "Vehicle condition"), document.vehicle_condition)}
    ${detail(text("الأعمال المنفذة", "Work completed"), document.work_summary)}
    ${document.parts_replaced ? detail(text("القطع المستبدلة", "Parts replaced"), document.parts_replaced) : ""}
    ${detail(text("شروط الضمان", "Warranty terms"), document.warranty_notes)}
    ${detail(text("ملاحظات التسليم", "Delivery notes"), document.satisfaction_notes)}
    ${detail(text("إقرار الاستلام", "Recipient declaration"), [declaration, deliveryConfirmationText[language]].filter(Boolean).join("\n"), true)}
    <section class="recipient" data-pdf-keep-together>
      <h2>${text("المستلم الفعلي للمركبة", "Actual vehicle recipient")}</h2>
      <div class="fields">
        ${field(text("الاسم الكامل", "Full name"), document.recipient_name)}
        ${field(text("رقم الهاتف", "Phone number"), document.recipient_phone, "ltr")}
        ${field(text("رقم البطاقة", "ID number"), document.recipient_id_number, "ltr")}
      </div>
      <div class="signature">
        <div><strong>${text("توقيع المستلم الإلكتروني", "Recipient electronic signature")}</strong>
          <span class="muted">${text("لغة التوقيع", "Signed in")} · ${signedLanguage}</span></div>
        <div class="ink"><img src="${signature}" alt="${text("توقيع المستلم", "Recipient signature")}"></div>
        ${field(text("التوقيع بتوقيت عُمان", "Signed in Oman time"), clock(document.signed_at), "ltr")}
      </div>
    </section>
    ${cards ? `<section class="attachments" data-pdf-keep-together>
      <h2>${text("بطاقة الهوية الوطنية للمستلم", "Recipient national ID")}</h2>
      <div class="cards">${cards}</div>
      <p class="confidential">${text("يتضمن هذا المستند صورة الهوية. احتفظ به في مكان آمن.", "This document contains an ID image. Store it securely.")}</p>
    </section>` : ""}
  </main></body></html>`;
}
