import { waitForPdfAssets } from "@/lib/pdfDocumentRenderer";
import { escapeHtml, PDF_HTML_SANDBOX, sanitizePdfHtml } from "@/lib/safeHtml";
import type { WorkerVehicleCardData } from "@/lib/workerVehicleCardData";
import cardCss from "./workerVehicleCardDocument.css?raw";

const copy = {
  ar: {
    title: "بطاقة مركبة للعمال",
    order: "أمر العمل",
    plate: "رقم اللوحة والحروف",
    vehicle: "المركبة / الموديل / السنة",
    arrival: "تاريخ الدخول",
    technician: "الفني المسؤول",
    location: "الموقع / رقم الموقف",
    status: "الحالة الحالية",
    tasks: "الأعمال المطلوبة وقطع الغيار",
    instruction: "ضع علامة بعد إنجاز البند",
    number: "م",
    description: "العمل / القطعة المطلوبة",
    quantity: "الكمية",
    done: "تم",
    taskNotes: "ملاحظات الفني / القطع الناقصة",
    continued: "تابع",
    notes: "ملاحظات بخط اليد",
    name: "اسم الفني",
    signature: "توقيع الفني",
    supervisor: "مراجعة المشرف",
    updated: "تاريخ التحديث",
    internal: "بطاقة داخلية لمتابعة العمل في الورشة",
    page: (page: number, total: number) => `صفحة ${page} من ${total}`,
    error: "تعذّر تجهيز بطاقة المركبة على مقاس A4.",
  },
  en: {
    title: "Vehicle work card",
    order: "Work order",
    plate: "Plate number and letters",
    vehicle: "Vehicle / model / year",
    arrival: "Arrival date",
    technician: "Assigned technician",
    location: "Location / bay number",
    status: "Current status",
    tasks: "Required work and parts",
    instruction: "Tick each item after completion",
    number: "No.",
    description: "Required work / part",
    quantity: "Qty",
    done: "Done",
    taskNotes: "Technician notes / missing parts",
    continued: "Continued",
    notes: "Handwritten notes",
    name: "Technician name",
    signature: "Technician signature",
    supervisor: "Supervisor review",
    updated: "Update date",
    internal: "Internal workshop card",
    page: (page: number, total: number) => `Page ${page} of ${total}`,
    error: "The vehicle work card could not be laid out on A4.",
  },
};

type Language = keyof typeof copy;
type CardRow = WorkerVehicleCardData["rows"][number];
type Sheet = { page: HTMLElement; tasks: HTMLTableSectionElement; filledRows: number };

const MANUAL_ROWS = 2;
const TYPICAL_ROWS = 8;

function field(label: string, value = "", large = false) {
  return `<div class="worker-card-field${large ? " worker-card-plate" : ""}">
    <span>${label}</span><b dir="${large ? "ltr" : "auto"}">${escapeHtml(value)}</b>
  </div>`;
}

function cardTemplate(card: WorkerVehicleCardData, language: Language, blank: boolean) {
  const labels = copy[language];
  const value = (text: string) => blank ? "" : text;
  return `<!DOCTYPE html><html lang="${language}" dir="${language === "ar" ? "rtl" : "ltr"}" data-pdf-paginated="1" data-pdf-print-scaling="none">
  <head><meta charset="utf-8"><title>${labels.title}</title><style data-pdf-margins="1">${cardCss}</style></head>
  <body><article class="page worker-vehicle-card">
    <header class="worker-card-heading">
      <h1>${labels.title}</h1>
      <div class="worker-card-order"><small>${labels.order}</small><b dir="ltr">${escapeHtml(value(card.workOrderNumber))}</b></div>
    </header>
    <div class="worker-card-identity">
      ${field(labels.plate, value(card.plate), true)}
      ${field(labels.vehicle, value(card.vehicle))}
    </div>
    <div class="worker-card-meta">
      ${field(labels.arrival, value(card.arrivalDate))}
      ${field(labels.technician, value(card.technician))}
      ${field(labels.location, value(card.location))}
      ${field(labels.status, value(card.status))}
    </div>
    <div class="worker-card-section"><h2>${labels.tasks}</h2><small>${labels.instruction}</small></div>
    <table class="worker-card-table">
      <thead><tr><th scope="col">${labels.number}</th><th scope="col">${labels.description}</th>
        <th scope="col">${labels.quantity}</th><th scope="col">${labels.done}</th><th scope="col">${labels.taskNotes}</th></tr></thead>
      <tbody></tbody>
    </table>
    <div class="worker-card-section"><h2>${labels.notes}</h2></div>
    <div class="worker-card-lines" aria-hidden="true"><div></div><div></div><div></div><div></div><div></div><div></div></div>
    <div class="worker-card-signoff">
      ${field(labels.name)}${field(labels.signature)}${field(labels.supervisor)}${field(labels.updated)}
    </div>
    <footer class="worker-card-footer"><span>${labels.internal}</span><span data-worker-card-page-number>${labels.page(1, 1)}</span></footer>
  </article></body></html>`;
}

function addTaskRow(sheet: Sheet, number?: number, quantity?: CardRow["quantity"], continuedLabel?: string) {
  const document = sheet.page.ownerDocument;
  const row = sheet.tasks.insertRow(number === undefined ? -1 : sheet.filledRows);
  row.insertCell().textContent = number === undefined ? "" : String(number);
  const details = row.insertCell();
  if (continuedLabel) {
    const note = document.createElement("small");
    note.textContent = continuedLabel;
    details.append(note);
  }
  const description = document.createElement("div");
  description.className = "worker-card-description";
  description.dir = "auto";
  details.append(description);
  row.insertCell().textContent = quantity === undefined ? "" : String(quantity);
  const completion = row.insertCell();
  if (!continuedLabel) {
    const box = document.createElement("span");
    box.className = "worker-card-checkbox";
    box.setAttribute("aria-hidden", "true");
    completion.append(box);
  }
  row.insertCell();
  return { row, description };
}

function fits(sheet: Sheet) {
  const footer = sheet.page.lastElementChild!;
  const padding = Number.parseFloat(sheet.page.ownerDocument.defaultView!.getComputedStyle(sheet.page).paddingBottom);
  return footer.getBoundingClientRect().bottom <= sheet.page.getBoundingClientRect().bottom - padding + 0.5;
}

function appendTask(sheet: Sheet, item: CardRow, number: number) {
  const { row, description } = addTaskRow(sheet, number, item.quantity);
  description.textContent = item.description;
  if (!fits(sheet)) {
    row.remove();
    return false;
  }
  sheet.filledRows++;
  return true;
}

type TextSegment = { index: number; segment: string };
type GraphemeSegmenter = new (language: string, options: { granularity: "grapheme" }) => { segment: (value: string) => Iterable<TextSegment> };

function graphemeEnds(value: string, language: Language): number[] {
  const Segmenter = (Intl as typeof Intl & { Segmenter?: GraphemeSegmenter }).Segmenter;
  if (Segmenter) {
    return Array.from(new Segmenter(language, { granularity: "grapheme" }).segment(value), part => part.index + part.segment.length);
  }
  // Keep Arabic combining marks with their letters on older browsers.
  return Array.from(value.matchAll(/\P{Mark}\p{Mark}*|\p{Mark}+/gu), match => match.index! + match[0].length);
}

function appendTaskFragment(sheet: Sheet, item: CardRow, number: number, continued: boolean, language: Language) {
  const labels = copy[language];
  const { row, description } = addTaskRow(sheet, number, continued ? undefined : item.quantity, continued ? labels.continued : undefined);
  const value = item.description;
  const ends = graphemeEnds(value, language);
  let minimum = 1;
  let maximum = ends.length;
  let capacity = 0;
  while (minimum <= maximum) {
    const count = Math.floor((minimum + maximum) / 2);
    description.textContent = value.slice(0, ends[count - 1]);
    if (fits(sheet)) {
      capacity = count;
      minimum = count + 1;
    } else {
      maximum = count - 1;
    }
  }
  if (!capacity) {
    row.remove();
    throw new Error(labels.error);
  }
  let boundary = ends[capacity - 1];
  if (capacity < ends.length) {
    // Prefer a nearby space so words remain legible across sheets.
    const earliest = Math.max(0, capacity - 30);
    for (let index = capacity - 1; index >= earliest; index--) {
      if (!/\s/u.test(value.charAt(ends[index] - 1))) continue;
      boundary = ends[index];
      break;
    }
  }
  description.textContent = value.slice(0, boundary);
  sheet.filledRows++;
  return value.slice(boundary);
}

function paginate(doc: Document, rows: WorkerVehicleCardData["rows"], language: Language) {
  const labels = copy[language];
  const first = doc.querySelector<HTMLElement>(".worker-vehicle-card");
  if (!first) throw new Error(labels.error);
  const template = first.cloneNode(true) as HTMLElement;
  const sheets: Sheet[] = [];
  function makeSheet(page = template.cloneNode(true) as HTMLElement) {
    const sheet = { page, tasks: page.querySelector<HTMLTableSectionElement>("tbody")!, filledRows: 0 };
    if (!page.isConnected) doc.body.append(page);
    for (let index = 0; index < MANUAL_ROWS; index++) addTaskRow(sheet);
    if (!fits(sheet)) throw new Error(labels.error);
    sheets.push(sheet);
    return sheet;
  }
  let sheet = makeSheet(first);
  rows.forEach((item, index) => {
    const number = index + 1;
    if (appendTask(sheet, item, number)) return;
    if (sheet.filledRows) {
      sheet = makeSheet();
      if (appendTask(sheet, item, number)) return;
    }
    let remaining = appendTaskFragment(sheet, item, number, false, language);
    while (remaining) {
      sheet = makeSheet();
      remaining = appendTaskFragment(sheet, { description: remaining }, number, true, language);
    }
  });
  while (sheet.tasks.rows.length < TYPICAL_ROWS) {
    const { row } = addTaskRow(sheet);
    if (fits(sheet)) continue;
    row.remove();
    break;
  }
  sheets.forEach(({ page }, index) => {
    page.querySelector("[data-worker-card-page-number]")!.textContent = labels.page(index + 1, sheets.length);
  });
}

/** Measure fixed A4 pages once, then give preview, PDF and print the same HTML. */
export async function buildWorkerVehicleCardHtml(card: WorkerVehicleCardData, language: Language, blank: boolean): Promise<string> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", PDF_HTML_SANDBOX);
  frame.inert = true;
  frame.style.cssText = "position:fixed;inset:0 auto auto -10000px;width:794px;height:1123px;border:0;pointer-events:none";
  frame.srcdoc = sanitizePdfHtml(cardTemplate(card, language, blank));
  const loaded = new Promise<Document>((resolve, reject) => {
    const failure = () => reject(new Error(copy[language].error));
    const timeout = setTimeout(failure, 5000);
    frame.addEventListener("load", () => {
      clearTimeout(timeout);
      if (frame.contentDocument) resolve(frame.contentDocument);
      else failure();
    }, { once: true });
  });
  try {
    document.body.append(frame);
    const doc = await loaded;
    await waitForPdfAssets(doc);
    paginate(doc, blank ? [] : card.rows, language);
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  } finally {
    frame.remove();
  }
}
