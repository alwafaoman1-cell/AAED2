import { normalizeIntakeSignerIdentity } from "@/lib/intakeSignerIdentity";
import { callVehiclePortalRpc, VehiclePortalError } from "@/lib/unifiedVehiclePortal";
import { isUuid } from "@/lib/uuid";

export interface DeliveryRecipient {
  recipient_name: string;
  recipient_phone: string;
  recipient_id_number: string;
}

interface DeliveryDetails extends DeliveryRecipient {
  handover_id: string;
  entry_id: string;
  entry_number: string;
  receipt_number: string;
  digest: string;
  delivered_at: string;
  vehicle: string;
  plate: string;
  mileage_out: string | null;
  vehicle_condition: string | null;
  work_summary: string | null;
  parts_replaced: string | null;
  warranty_notes: string | null;
  satisfaction_notes: string | null;
  workshop_representative: string | null;
  declaration_ar: string;
  declaration_en: string;
}

export interface PortalDelivery extends DeliveryDetails {
  signed_at: string | null;
  can_view_document: boolean;
  has_delivery_photos: boolean;
  photo_order_id: string | null;
}

export interface PortalDeliveryDocument extends DeliveryDetails {
  signature_data_url: string;
  identity_images: string[];
  signed_at: string;
  signed_language: "ar" | "en";
}

export interface DeliveryConfirmation extends DeliveryRecipient {
  signature: string;
  images: string[];
  consent: boolean;
  language: "ar" | "en";
}

export function deliveryRecipient(fields: DeliveryRecipient): DeliveryRecipient | null {
  const phone = normalizeIntakeSignerIdentity("", fields.recipient_phone).idNumber.replace(/[\s()-]/g, "");
  const { fullName, idNumber, valid } = normalizeIntakeSignerIdentity(fields.recipient_name, fields.recipient_id_number);
  if (!valid || !/^\+?[0-9]{7,15}$/.test(phone)) return null;
  return { recipient_name: fullName, recipient_phone: phone, recipient_id_number: idNumber };
}

export async function readPortalDelivery(token: string, session: string, handoverId: string | null, receipt: string) {
  if (!receipt || (handoverId !== null && !isUuid(handoverId))) throw new VehiclePortalError("changed");
  const row = await callVehiclePortalRpc<PortalDelivery>("customer_vehicle_portal_delivery", {
    p_token: token, p_session: session, p_handover_id: handoverId,
  });
  if (!isUuid(row?.handover_id) || !isUuid(row.entry_id) || (handoverId && row.handover_id !== handoverId)
    || row.receipt_number !== receipt || !/^[a-f0-9]{64}$/.test(row.digest) || !Number.isFinite(Date.parse(row.delivered_at))
    || (row.signed_at !== null && !Number.isFinite(Date.parse(row.signed_at)))) throw new VehiclePortalError("changed");
  return row;
}

export async function readPortalDeliveryDocument(token: string, session: string, row: PortalDelivery) {
  if (!row.signed_at || row.can_view_document !== true) throw new VehiclePortalError("unavailable");
  const doc = await callVehiclePortalRpc<PortalDeliveryDocument>("customer_vehicle_portal_delivery_document", {
    p_token: token, p_session: session, p_handover_id: row.handover_id,
  });
  if (!doc || doc.handover_id !== row.handover_id || doc.entry_id !== row.entry_id || doc.receipt_number !== row.receipt_number
    || row.signed_at !== doc.signed_at || row.digest !== doc.digest || !doc.signature_data_url?.startsWith("data:image/png;base64,")
    || !Array.isArray(doc.identity_images) || doc.identity_images.length > 2
    || doc.identity_images.some(image => typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,") || image.length > 600000)
    || !deliveryRecipient(doc) || !["ar", "en"].includes(doc.signed_language)) throw new VehiclePortalError("changed");
  return doc;
}

/** No upload before the signature. The server saves the consent, recipient and
 * rasterized ID in one transaction. Only its separate, verified read is shown. */
export async function confirmPortalDelivery(token: string, session: string, row: PortalDelivery, input: DeliveryConfirmation) {
  const person = deliveryRecipient(input);
  if (!person || row.signed_at || !input.consent || !input.signature.startsWith("data:image/png;base64,")
    || input.images.length > 2 || input.images.some(image => !image.startsWith("data:image/jpeg;base64,") || image.length > 600000)) {
    throw new VehiclePortalError("failed");
  }
  const saved = await callVehiclePortalRpc<{ signed_at: string; digest: string; handover_id: string }>("customer_vehicle_portal_confirm_delivery", {
    p_token: token, p_session: session, p_handover_id: row.handover_id, p_digest: row.digest,
    p_name: person.recipient_name, p_phone: person.recipient_phone, p_id_number: person.recipient_id_number,
    p_signature: input.signature, p_identity_images: input.images, p_language: input.language, p_consent: input.consent,
  });
  if (!saved || saved.handover_id !== row.handover_id || saved.digest !== row.digest || !Number.isFinite(Date.parse(saved.signed_at))) {
    throw new VehiclePortalError("changed");
  }
  const confirmed = { ...row, signed_at: saved.signed_at, can_view_document: true };
  const document = await readPortalDeliveryDocument(token, session, confirmed);
  if (document.recipient_name !== person.recipient_name || document.recipient_phone !== person.recipient_phone
    || document.recipient_id_number !== person.recipient_id_number || document.signature_data_url !== input.signature
    || document.signed_language !== input.language || document.identity_images.length !== input.images.length
    || document.identity_images.some((img, index) => img !== input.images[index])) throw new VehiclePortalError("changed");
  return { confirmed, document };
}
