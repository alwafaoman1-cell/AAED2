import { supabase } from "@/integrations/supabase/client";
import { hashClaimEstimateContent } from "./claimEstimateLifecycle";
import { getClaimEstimateHtml, type ClaimEstimatePayload } from "./insurancePdfTemplates";
import { readCloudSetting } from "./cloudSettings";
import { getTemplateSettingsAsync } from "./pdfTemplateSettings";
import { formatDateLatin } from "./numberUtils";
import { formatPlate, parseFullPlate } from "./plateUtils";
import { buildHtmlWithPageMarginStyle } from "./pdfLayoutSettings";
import { sanitizePdfHtml } from "./safeHtml";

export const DEFAULT_ESTIMATE_TERMS = [
  "هذا التقدير ساري لمدة 30 يوماً من تاريخ الإصدار.",
  "الأسعار خاضعة للمراجعة عند اكتشاف أضرار خفية أثناء الفك.",
  "العمل لا يبدأ إلا بعد الموافقة الخطية من شركة التأمين.",
  "أي قطع إضافية أو خدمات خارج البنود المُدرجة تُحتسب بشكل منفصل.",
  "مدة الإصلاح المقدّرة تبدأ من تاريخ توفر القطع المعتمدة.",
].join("\n");

export const DEFAULT_ESTIMATE_TERMS_EN = [
  "This estimate is valid for 30 days from the issue date.",
  "Prices are subject to review if hidden damage is found during dismantling.",
  "Work begins only after written approval from the insurer.",
  "Additional parts or services outside the listed items are charged separately.",
  "The estimated repair period starts when the approved parts become available.",
].join("\n");

export async function loadRepairEstimateTerms(): Promise<string> {
  const [terms] = await Promise.all([
    readCloudSetting("claim_estimate_terms", DEFAULT_ESTIMATE_TERMS),
    getTemplateSettingsAsync(),
  ]);
  return terms;
}

export function normalizeClaimEstimationType(value: unknown) {
  return value === "upl" || value === "lump_sum" ? value : "auto";
}

function cleanEstimateText(text?: string | null) {
  return (text || "").replace(/\[LPO(?:_DATE|_AMOUNT|_NOTE)?:[^\]]*\]\n?/gi, "")
    .split("\n").filter(line => !/\bLPO\b/i.test(line)).join("\n").trim();
}

type EstimateOptions = { number: string; language: "ar" | "en"; terms?: string; showBadge?: boolean; previewPhotos?: string[] };

export function repairEstimatePlate(claim: Record<string, any>): string {
  const vehicle = claim.vehicle || {};
  const plate = vehicle.plate_number || claim.vehicle_plate || "";
  const parsed = parseFullPlate(plate);
  return parsed.digits ? formatPlate({ plate_number: parsed.digits, plate_letters: vehicle.plate_letters || parsed.letters }) : plate;
}

export function repairEstimatePayload(claim: Record<string, any>, options: EstimateOptions): ClaimEstimatePayload {
  const vehicle = claim.vehicle || {};
  const terms = options.terms ?? DEFAULT_ESTIMATE_TERMS;
  const type = normalizeClaimEstimationType(claim.estimation_type);
  const date = claim.estimate_date || claim.created_at?.slice(0, 10);
  return {
    estimateNumber: options.number,
    claimNumber: claim.claim_number || "—",
    date: date ? formatDateLatin(date) : "—",
    insuranceCompany: claim.insurance_company || "—",
    policyNumber: claim.policy_number || null,
    policyExpiry: claim.policy_expiry_date ? formatDateLatin(claim.policy_expiry_date) : null,
    adjusterName: claim.adjuster_name || null,
    adjusterPhone: claim.adjuster_phone || null,
    incidentDate: claim.incident_date ? formatDateLatin(claim.incident_date) : null,
    incidentLocation: claim.incident_location || null,
    incidentDescription: claim.incident_description || null,
    customerName: claim.vehicle_owner_name || claim.customer?.name || null,
    customerPhone: claim.vehicle_owner_phone || claim.customer?.phone || null,
    vehicle: {
      make: vehicle.brand || claim.vehicle_make || null,
      model: vehicle.model || claim.vehicle_model || null,
      plate: repairEstimatePlate(claim) || null,
      year: Number(vehicle.year || claim.vehicle_year) || null,
      color: vehicle.color || claim.vehicle_color || null,
      vin: vehicle.vin_number || vehicle.vin || claim.vehicle_vin || null,
    },
    estimationType: type,
    lumpSumAmount: Number(claim.estimated_cost ?? claim.estimated_amount ?? 0),
    uplItems: type === "upl" && Array.isArray(claim.upl_items) ? claim.upl_items.map((item: any) => ({
      description: item.description || "",
      quantity: Number(item.quantity) || 1,
      unit_price: Number(item.unit_price) || 0,
    })) : undefined,
    approvedAmount: claim.approved_amount == null ? null : Number(claim.approved_amount),
    deductibleAmount: Number(claim.deductible_amount) || 0,
    terms: cleanEstimateText(options.language === "en" && terms === DEFAULT_ESTIMATE_TERMS ? DEFAULT_ESTIMATE_TERMS_EN : terms) || null,
    notes: cleanEstimateText(claim.notes) || null,
    damagePhotos: options.previewPhotos ?? claim.damage_photos ?? [],
    showEstimateBadge: options.showBadge ?? true,
  };
}

export function buildRepairEstimateHtml(claim: Record<string, any>, options: EstimateOptions): string {
  return getClaimEstimateHtml(repairEstimatePayload(claim, options), options.language);
}

export function joinEstimatePages(documents: string[]) {
  const parser = new DOMParser();
  const pages = documents.map(html => parser.parseFromString(sanitizePdfHtml(html), "text/html"));
  const first = pages[0];
  if (!first || pages.some(doc => !doc.querySelector(".page"))) throw new Error("CLAIM_ESTIMATE_PAGES_MISSING");
  for (const doc of pages.slice(1)) first.body.append(...Array.from(doc.body.children));
  return "<!DOCTYPE html>" + first.documentElement.outerHTML;
}

export function repairEstimateTotal(row: Record<string, any>) {
  if (row.estimation_type === "upl" && Array.isArray(row.upl_items) && row.upl_items.length) {
    return row.upl_items.reduce((sum: number, item: any) =>
      sum + (Number(item.quantity) || 1) * (Number(item.unit_price) || 0), 0) as number;
  }
  return Number(row.estimated_cost ?? row.estimated_amount ?? 0);
}

// Reserving the first number updates the claim. Take the document and its
// compare-and-swap timestamp from the same post-reservation read.
export async function readEstimateSource(claimId: string, number: string) {
  const { data, error } = await supabase.from("insurance_claims")
    .select("*,customer:customers(name,phone),vehicle:vehicles(brand,model,plate_number,plate_letters,year,vin_number,vin,color)")
    .eq("id", claimId).is("deleted_at", null).single();
  if (error) throw error;
  const row = data as unknown as Record<string, any>;
  if (!row?.updated_at || row.claim_estimate_number !== number) throw new Error("CLAIM_ESTIMATE_STALE");
  return row;
}

export function isCurrentRepairEstimate(row: Record<string, any>) {
  return !!row.claim_estimate_storage_path?.endsWith(".pdf")
    && (["ready", "sent"].includes(row.claim_estimate_document_status)
      || (row.claim_estimate_document_status === "modified_after_send" && !!row.claim_estimate_generated_at
        && Date.parse(row.claim_estimate_generated_at) >= Date.parse(row.claim_estimate_modified_at)));
}

/** Opening a current document in a different language or toggling the
 * badge is a local rendition. It must not replace a previously issued PDF. */
export async function prepareRepairEstimate(claimId: string, options: EstimateOptions, forSharing = false) {
  const [row, terms] = await Promise.all([readEstimateSource(claimId, options.number),
    options.terms === undefined ? loadRepairEstimateTerms() : getTemplateSettingsAsync().then(() => options.terms)]);
  const html = buildRepairEstimateHtml(row, { ...options, terms });
  if (!forSharing && isCurrentRepairEstimate(row)
    && await hashClaimEstimateContent(html) !== row.claim_estimate_content_hash) {
    return { html, saved: null };
  }
  try {
    const saved = await saveRepairEstimatePdf({ claimId, number: options.number, html, expectedUpdatedAt: row.updated_at });
    return { html, saved };
  } catch (error) {
    if (forSharing || !["PGRST202", "42883"].includes((error as { code?: string })?.code)) throw error;
    return { html, saved: null, archiveUnavailable: true };
  }
}

export async function renderRepairEstimatePdf(html: string, number: string): Promise<Blob> {
  const { generatePdfFromHtml } = await import("./htmlToPdf");
  return generatePdfFromHtml({
    htmlContent: sanitizePdfHtml(buildHtmlWithPageMarginStyle(html, "portrait")),
    fileName: "Estimate-" + number, download: false, footer: { enabled: false },
  });
}

type WriteInput = { claimId: string; number: string; html: string; blob?: Blob; expectedUpdatedAt?: string };
export type EstimateReference = { path: string; revision: number };
type WriteState = EstimateReference & { updated_at: string; status: string; reuse?: boolean; token?: string };
type SavedEstimate = EstimateReference & { updatedAt: string; status: string; url: string; blob: Blob; reused: boolean };

async function estimateRpc(name: string, params: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(name as never, params as never);
  if (error) throw error;
  return data as unknown as WriteState;
}

function validatePath(claimId: string, path: string) {
  const pieces = path?.split("/");
  if (pieces?.length !== 4 || !pieces[0] || pieces[1] !== claimId || pieces[2] !== "claim_estimate"
    || !/^[\w.-]+\.pdf$/i.test(pieces[3])) throw new Error("CLAIM_ESTIMATE_PATH_INVALID");
}

export async function estimateSignedUrl(path: string, version: string | number, ttl = 120) {
  const { data, error } = await supabase.storage.from("insurance-docs").createSignedUrl(path, ttl);
  if (error || !data?.signedUrl) throw error || new Error("CLAIM_ESTIMATE_READ_FAILED");
  const url = new URL(data.signedUrl);
  url.searchParams.set("v", String(version));
  return url.href;
}

async function readVerifiedPdf(url: string, expected?: Blob) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("CLAIM_ESTIMATE_READ_FAILED");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") throw new Error("CLAIM_ESTIMATE_INVALID_PDF");
  if (expected) {
    const source = new Uint8Array(await expected.arrayBuffer());
    if (bytes.length !== source.length || bytes.some((b, i) => b !== source[i])) throw new Error("CLAIM_ESTIMATE_READ_MISMATCH");
    return expected;
  }
  return new Blob([bytes], { type: "application/pdf" });
}

const writing = new Map<string, { html: string; request: Promise<SavedEstimate> }>();

export async function saveRepairEstimatePdf(input: WriteInput): Promise<SavedEstimate> {
  if (!input.number?.trim() || !input.html?.trim()) throw new Error("CLAIM_ESTIMATE_REQUIRED");
  const key = JSON.stringify([input.claimId, input.number, input.expectedUpdatedAt]);
  const pending = writing.get(key);
  if (pending) {
    if (pending.html === input.html) return pending.request;
    throw new Error("CLAIM_ESTIMATE_BUSY");
  }
  // Claim the in-flight slot before the first async operation (including SHA).
  const request = hashClaimEstimateContent(input.html).then(hash => persist(input, hash)).finally(() => writing.delete(key));
  writing.set(key, { html: input.html, request });
  return request;
}

async function persist(input: WriteInput, hash: string): Promise<SavedEstimate> {
  const { claimId, number, html } = input;
  const start = await estimateRpc("begin_repair_estimate_write", {
    p_claim_id: claimId, p_estimate_number: number, p_content_hash: hash,
    p_expected_updated_at: input.expectedUpdatedAt || null,
  });
  const { path, token } = start;
  if (start.reuse) {
    validatePath(claimId, path);
    const url = await estimateSignedUrl(path, start.revision);
    const blob = await readVerifiedPdf(url);
    return { path, revision: start.revision, status: start.status, updatedAt: start.updated_at, blob, url, reused: true };
  }
  if (!token) throw new Error("CLAIM_ESTIMATE_WRITE_DENIED");
  const finish = (commit: boolean) => estimateRpc("finish_repair_estimate_write", {
    p_claim_id: claimId, p_token: token, p_commit: commit,
  });
  try {
    validatePath(claimId, path);
    if (!/\/working-[\da-f-]+\.pdf$/i.test(path)) throw new Error("CLAIM_ESTIMATE_READ_ONLY");
    const blob = input.blob ?? await renderRepairEstimatePdf(html, number);
    if (!blob.size || blob.type !== "application/pdf") throw new Error("CLAIM_ESTIMATE_INVALID_PDF");
    const { error } = await supabase.storage.from("insurance-docs").upload(path, blob, {
      upsert: true, cacheControl: "0", contentType: "application/pdf", metadata: { estimate_token: token },
    });
    if (error) throw error;
    const url = await estimateSignedUrl(path, token);
    await readVerifiedPdf(url, blob);
    const result = await finish(true);
    if (result?.path !== path || !(result.revision > 0)) throw new Error("CLAIM_ESTIMATE_UPLOAD_NOT_CONFIRMED");
    return { path, revision: result.revision, status: result.status, updatedAt: result.updated_at, blob, url, reused: false };
  } catch (error) {
    await finish(false).catch(() => undefined);
    throw error;
  }
}

export async function sealRepairEstimate(claimId: string, ref: EstimateReference, sent = false) {
  validatePath(claimId, ref.path);
  const result = await estimateRpc("seal_repair_estimate", {
    p_claim_id: claimId, p_path: ref.path, p_revision: ref.revision, p_sent: sent,
  });
  if (result?.path !== ref.path || result.revision !== ref.revision) throw new Error("CLAIM_ESTIMATE_STALE");
  return result;
}

export async function shareEstimatePreview(claimId: string, number: string, html: string, language: "ar" | "en", showBadge = true) {
  const [row, terms] = await Promise.all([readEstimateSource(claimId, number), loadRepairEstimateTerms()]);
  const current = buildRepairEstimateHtml(row, { number, language, terms, showBadge });
  if (current !== html) throw new Error(language === "en" ? "Refresh the estimate before sharing." : "حدّث التقدير قبل المشاركة.");
  const saved = await saveRepairEstimatePdf({ claimId, number, html, expectedUpdatedAt: row.updated_at });
  await sealRepairEstimate(claimId, saved);
  return {
    url: await estimateSignedUrl(saved.path, saved.revision, 7 * 86400), path: saved.path,
    size: saved.blob.size, fileName: "Estimate-" + number.replace(/[^A-Za-z0-9._-]/g, "_") + ".pdf",
  };
}
