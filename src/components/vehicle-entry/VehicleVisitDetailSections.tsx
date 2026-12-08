import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { vehicleRunningStatusLabel } from "@/lib/vehicleRunningStatus";
import { currentVehicleEntrySignatures } from "@/lib/vehicleEntryService";
import "@/lib/i18n/vehicleVisitDetailWorkspace";
import { mergeRecordedSnapshot, visitRecordedValue } from "@/lib/vehicleVisitPresentation";

export function VisitField({ label, value }: { label: string; value?: ReactNode }) {
  const { t } = useTranslation("vehicleVisitDetailWorkspace");
  const missing = value == null || typeof value === "string" && value.trim() === "";
  return <div className="min-w-0 space-y-1 py-2"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm font-medium leading-6">{missing ? <span className="font-normal text-muted-foreground">{t("unknown")}</span> : value}</dd></div>;
}

export function VehicleVisitCondition({ entry }: { entry: any }) {
  const { t, i18n } = useTranslation("vehicleVisitDetailWorkspace"); const en = i18n.language.startsWith("en");
  const condition = mergeRecordedSnapshot(entry.condition_snapshot, entry.vehicle_condition);
  const review = condition.review_return;
  const marks = entry.damage_marks ?? entry.vehicle_entry_damage_marks ?? [];
  const value = (v: unknown) => visitRecordedValue(v, en);
  return <Card className="min-w-0 space-y-5 p-4 sm:p-5">
    <h2 className="text-lg font-semibold">{t("condition")}</h2>
    <dl className="grid grid-cols-2 gap-x-5 gap-y-1 rounded-xl bg-muted/30 p-3 lg:grid-cols-4">
      <VisitField label={t("running")} value={vehicleRunningStatusLabel(condition.running_status ?? review?.running_status, i18n.language)} />
      <VisitField label={t("odometer")} value={entry.vehicle_snapshot?.mileage ?? review?.mileage} />
      <VisitField label={t("fuel")} value={value(entry.vehicle_contents?.fuel_level)} />
      <VisitField label={t("conditionDescription")} value={value(condition.condition_description)} />
    </dl>
    <section className="space-y-2 border-t pt-4"><h3 className="font-semibold">{t("technical")}</h3><p className="text-sm text-muted-foreground">{entry.vehicle_technical_declaration ? t("technicalSaved", { revision: entry.vehicle_technical_declaration.revision }) : t("technicalMissing")}</p>{entry.vehicle_technical_declaration && <dl className="grid grid-cols-2 gap-x-5"><VisitField label={t("technicalAuthor")} value={entry.vehicle_technical_declaration.form_data?.authorized_person} /><VisitField label={t("technicalDate")} value={entry.vehicle_technical_declaration.form_data?.date} /></dl>}</section>
    <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      {marks.some((mark: any) => mark.x != null && mark.y != null) && <div className="relative mx-auto aspect-[944/1676] w-full max-w-[190px] overflow-hidden rounded-xl border bg-white">
        <img src="/assets/vehicle-damage-map.png" alt={t("damageMap")} className="absolute inset-0 h-full w-full object-contain" />
        {marks.filter((mark: any) => mark.x != null && mark.y != null).map((mark: any) => <span key={`${mark.mark_number}-${mark.x}-${mark.y}`} className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-destructive text-xs font-bold text-destructive-foreground" style={{ left: `${mark.x}%`, top: `${mark.y}%` }}>{mark.mark_number}</span>)}
      </div>}
      <dl className={marks.some((mark: any) => mark.x != null && mark.y != null) ? "space-y-2" : "space-y-2 lg:col-span-2"}>
        <VisitField label={t("visibleDamage")} value={value(condition.visible_damage)} /><VisitField label={t("incident")} value={value(condition.incident_description)} /><VisitField label={t("intakeNotes")} value={entry.notes} />
        {review && <><VisitField label={t("returnReason")} value={review.reason} /><VisitField label={t("newDamage")} value={review.new_damage === true ? t("yes") : review.new_damage === false ? t("no") : undefined} /><VisitField label={t("description")} value={review.new_damage_notes} /></>}
      </dl>
    </div>
    {marks.length ? <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[560px] text-start text-sm"><thead className="bg-muted/40"><tr>{["#", t("part"), t("damageType"), t("description"), t("expectedAction")].map(label => <th key={label} className="p-3 text-start font-medium">{label}</th>)}</tr></thead><tbody>{marks.map((mark: any) => <tr key={mark.id ?? mark.mark_number} className="border-t"><td className="p-3"><Badge variant="outline">{mark.mark_number}</Badge></td><td className="p-3">{value(mark.vehicle_part) ?? t("unknown")}</td><td className="p-3">{value(mark.damage_type) ?? t("unknown")}</td><td className="p-3">{mark.description || t("unknown")}</td><td className="p-3">{value(mark.expected_action) ?? t("unknown")}</td></tr>)}</tbody></table></div> : <p className="text-sm text-muted-foreground">{t("noDamageDetails")}</p>}
  </Card>;
}

export function VehicleVisitSavedSignatures({ entry }: { entry: any }) {
  const { t, i18n } = useTranslation("vehicleVisitDetailWorkspace"); const en = i18n.language.startsWith("en");
  const signatures = currentVehicleEntrySignatures(entry);
  return <Card className="space-y-4 p-4 sm:p-5"><h2 className="text-lg font-semibold">{t("declarations")}</h2>
    <p className="text-sm leading-7 text-muted-foreground">{en ? entry.declaration_en || t("unknown") : entry.declaration_ar || t("unknown")}</p>
    <div className="grid gap-3 sm:grid-cols-2">{(["receiver", "delivered_by"] as const).map(role => { const signature = signatures.find((row: any) => row.signature_role === role); return <div key={role} className="rounded-xl border p-4"><p className="text-sm font-medium">{t(role === "receiver" ? "receiverSignature" : "signerSignature")}</p>{signature?.signature_data_url ? <img src={signature.signature_data_url} alt={t(role === "receiver" ? "receiverSignature" : "signerSignature")} className="mt-3 h-20 max-w-full rounded bg-white object-contain" /> : <p className="mt-3 text-sm text-muted-foreground">{t("emptySignature")}</p>}{signature?.signer_name && <p className="mt-2 text-xs text-muted-foreground">{signature.signer_name}</p>}</div>; })}</div>
    <p className="text-xs leading-6 text-muted-foreground">{t("signatureHint")}</p>
  </Card>;
}
