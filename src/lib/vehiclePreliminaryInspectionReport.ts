import { formatPlate } from "@/lib/plateUtils";
import { getTemplateSettings, type PdfTemplateSettings } from "@/lib/pdfTemplateSettings";
import { escapeHtml, safePdfImageSrc } from "@/lib/safeHtml";
import { vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { vehicleRunningStatusLabel } from "@/lib/vehicleRunningStatus";
import type { VehicleIntakeProgress } from "@/lib/vehicleVisitIntake";

type ReportVehicle = Parameters<typeof formatPlate>[0] & { make?: string; brand?: string; model?: string; year?: number | string; mileage?: number | string | null };
type ReportEntry = {
  entry_number?: string;
  status?: string;
  arrival_date?: string;
  arrival_time?: string;
  customer?: { name?: string; phone?: string };
  customer_snapshot?: { name?: string; phone?: string };
  vehicle?: ReportVehicle;
  vehicle_snapshot?: ReportVehicle;
  vehicle_condition?: VehicleIntakeProgress & { running_status?: string; visible_damage?: string; additional_notes?: string; arrival_time_precision?: string };
  vehicle_media?: { media_type?: string; category?: string; uploaded_at?: string; url?: string; public_url?: string }[];
};

export function buildVehiclePreliminaryInspectionHtml(entry: ReportEntry, language: "ar" | "en", settings: Pick<PdfTemplateSettings, "companyName" | "companyNameEn" | "logoUrl"> = getTemplateSettings()) {
  const en = language === "en";
  const text = (ar: string, english: string) => en ? english : ar;
  const title = text("محضر معاينة أولية", "Preliminary inspection report");
  const condition = entry.vehicle_condition;
  const inspection = condition?.preliminary_inspection_snapshot;
  const customer = { ...entry.customer, ...entry.customer_snapshot };
  const vehicle = { ...entry.vehicle, ...entry.vehicle_snapshot };
  const date = inspection?.inspection_date || entry.arrival_date;
  const time = inspection ? vehicleEntryArrivalTime({ arrival_time: inspection.inspection_time, vehicle_condition: { arrival_time_precision: inspection.time_precision } }, language) : vehicleEntryArrivalTime(entry, language);
  const mileage = inspection ? inspection.odometer : vehicle.mileage;
  const logo = safePdfImageSrc(settings.logoUrl);
  const arrival = Date.parse(condition?.arrival_confirmation_at || "");
  const safePhotos = (entry.vehicle_media || []).filter((photo) => photo.media_type === "image"
    && ["main_damage", "plate_number"].includes(photo.category || "")
    && (!Number.isFinite(arrival) || Date.parse(photo.uploaded_at || "") < arrival))
    .map((photo) => ({ src: safePdfImageSrc(photo.url || photo.public_url), label: photo.category === "main_damage" ? text("الضرر الرئيسي", "Main damage") : text("اللوحة", "Plate") }))
    .filter((photo) => photo.src);
  const field = (label: string, value: unknown) => `<div><dt>${escapeHtml(label)}</dt><dd><bdi>${escapeHtml(value == null || value === "" ? "—" : value)}</bdi></dd></div>`;

  return `<!doctype html><html lang="${language}" dir="${en ? "ltr" : "rtl"}"><head><meta charset="utf-8"><title>${title}</title><style>
  @page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#17253a;background:#fff;font:13px/1.6 Arial,Tahoma,sans-serif}.page{width:190mm;max-width:100%;margin:auto;padding:8mm 6mm}
  header{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:2px solid #17253a;padding-bottom:10px;margin-bottom:14px}header img{max-width:120px;max-height:54px;object-fit:contain}h1{font-size:22px;line-height:1.3;margin:3px 0}h2{font-size:15px;margin:0 0 5px}p,dd,figure{margin:0}.notice{border:1px solid #c6cfdb;background:#f4f6f9;padding:8px 10px;border-radius:5px;margin-bottom:12px}
  dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;margin:0 0 12px}dl>div{border-bottom:1px solid #d8e1eb;padding-bottom:4px}dt{font-size:11px;color:#435169}dd{font-weight:600;overflow-wrap:anywhere}.description{white-space:pre-wrap;overflow-wrap:anywhere}section{margin-top:12px;break-inside:avoid}.photos{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.photos img{display:block;width:100%;height:43mm;object-fit:contain;border:1px solid #d8e1eb}.photos figcaption{font-size:11px;margin-top:2px}
  </style></head><body><main class="page">
  <header><div><span>${escapeHtml(en ? settings.companyNameEn : settings.companyName)}</span><h1>${title}</h1><strong><bdi>${escapeHtml(entry.entry_number || "—")}</bdi>${entry.status === "Draft" ? ` · ${text("مسودة", "Draft")}` : ""}</strong></div>${logo ? `<img src="${logo}" alt="${text("شعار الورشة", "Workshop logo")}">` : ""}</header>
  <p class="notice">${text("يوثّق هذا المحضر الحالة الظاهرة وقت المعاينة، وكانت المركبة بعهدة العميل. يُوثّق الاستلام واعتماد الإصلاح كلٌّ في سجله.", "This report records the visible condition while the vehicle was in customer custody. Workshop intake and repair approval are recorded separately.")}</p>
  <dl>${field(text("العميل", "Customer"), customer.name)}${field(text("الهاتف", "Phone"), customer.phone)}
  ${field(text("المركبة", "Vehicle"), [vehicle.make || vehicle.brand, vehicle.model, vehicle.year].filter(Boolean).join(" "))}${field(text("رقم اللوحة", "Plate"), formatPlate(vehicle))}
  ${field(text("وقت المعاينة", "Inspected at"), [date, time].filter(Boolean).join(" "))}${field(text("حالة التشغيل", "Running condition"), vehicleRunningStatusLabel(inspection ? inspection.running_status : condition?.running_status, language))}
  ${mileage == null || mileage === "" ? "" : field(text("قراءة العداد (كم)", "Odometer (km)"), mileage)}</dl>
  <section><h2>${text("الأضرار الظاهرة", "Visible damage")}</h2><p class="description" dir="auto">${escapeHtml((inspection ? inspection.visible_damage : condition?.visible_damage) || "—")}</p></section>
  ${(inspection ? inspection.notes : condition?.additional_notes) ? `<section><h2>${text("الملاحظات", "Notes")}</h2><p class="description" dir="auto">${escapeHtml(inspection ? inspection.notes : condition?.additional_notes)}</p></section>` : ""}
  ${safePhotos.length ? `<section><h2>${text("صور المعاينة", "Inspection photos")}</h2><div class="photos">${safePhotos.map(({ src, label }) => `<figure><img src="${src}" alt="${escapeHtml(label)}"/><figcaption>${escapeHtml(label)}</figcaption></figure>`).join("")}</div></section>` : ""}
  </main></body></html>`;
}
