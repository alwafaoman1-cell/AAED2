import { useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Check, ClipboardList, LoaderCircle, Save, WalletCards } from "lucide-react";
import WorkflowRequirementsBanner from "@/components/WorkflowRequirementsBanner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { VehicleEntryConditionStep } from "@/components/vehicle-entry/VehicleEntryConditionStep";
import { VehicleEntryExtraction } from "@/components/vehicle-entry/VehicleEntryExtraction";
import { VehicleEntryIdentityStep } from "@/components/vehicle-entry/VehicleEntryIdentityStep";
import { VehicleEntryReviewStep } from "@/components/vehicle-entry/VehicleEntryReviewStep";
import { isVehicleVisitAwaitingArrival } from "@/lib/vehicleVisitIntake";
import type { VehicleEntryEditor } from "@/hooks/useVehicleEntryEditor";
import "@/lib/i18n/supervisorEntry";

type Props = {
  editor: VehicleEntryEditor;
  closed: boolean;
  actionBarRef: Ref<HTMLDivElement>;
};

export function SupervisorVehicleIntakeForm({ editor, closed, actionBarRef }: Props) {
  const { t, i18n } = useTranslation();
  const { form, channel, purpose, setChannel, setPurpose, canSave, saving, handleSave, uploading, isEdit, visit } = editor;
  const [arrivalConfirmed, setArrivalConfirmed] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const draft = form.status === "Draft";
  const busy = saving || uploading || extracting;
  const needsArrivalConfirmation = draft && purpose === "workshop";
  const selectedPlate = [form.vehicle.plate_letters, form.vehicle.plate_number].filter(Boolean).join(" ");
  const selectedVehicle = [form.vehicle.make, form.vehicle.model, form.vehicle.year].filter(Boolean).join(" ");
  const location = visit.data?.entry.vehicle_location ?? form.vehicle_location;
  const locationLabel = location === "داخل الورشة" ? t("vehicleIntakeWizard.inside")
    : location === "مع العميل" ? t("vehicleIntakeWizard.withCustomer") : "—";
  const awaitingArrival = isVehicleVisitAwaitingArrival(editor.detail.data);
  const finalLabel = !draft ? "vehicleIntakeWizard.saveEdit"
    : purpose === "inspection" ? "supervisorEntry:intakeSaveInspection" : "vehicleIntakeWizard.save";

  return <div className="space-y-4" dir={i18n.dir()}>
    <WorkflowRequirementsBanner {...editor.workflowRequirements} />
    <header className="flex flex-wrap items-center gap-2">
      <span className="grid size-10 place-items-center rounded-lg bg-primary/10 text-primary">
        <ClipboardList size={20} aria-hidden="true" />
      </span>
      <h1 className="text-xl font-bold sm:text-2xl">{t(isEdit ? "vehicleIntakeWizard.editTitle" : "vehicleIntakeWizard.title")}</h1>
      {form.entry_number && <bdi className="rounded-md bg-muted px-2 py-1 font-mono text-sm font-semibold" dir="ltr">{form.entry_number}</bdi>}
    </header>
    {closed && <p role="alert" className="rounded-lg border border-warning p-3 text-warning">{t("vehicleIntakeWizard.VEHICLE_INTAKE_CLOSED")}</p>}
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <fieldset disabled={saving || closed} className="min-w-0 space-y-3">
        {!closed && <VehicleEntryExtraction editor={editor} variant="supervisor" onBusyChange={setExtracting} />}
        <Card className="space-y-3 p-3 sm:p-4">
          <h2 className="flex items-center gap-2 font-semibold"><WalletCards className="size-5 text-primary" aria-hidden="true" />{t("supervisorEntry:intakeVisitType")}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5" role="group" aria-label={t("vehicleIntakeWizard.channelTitle")}>
              <p className="text-sm font-medium">{t("supervisorEntry:intakeChannel")}</p>
              <div className="grid grid-cols-2 gap-2">
                {(["cash", "insurance"] as const).map((kind) => <Button key={kind} type="button"
                  disabled={Boolean(form.insurance_claim_id || form.work_order_id)}
                  variant={channel === kind ? "default" : "outline"} aria-pressed={channel === kind}
                  className="h-auto whitespace-normal py-2"
                  onClick={() => setChannel(kind)}>{t(`vehicleIntakeWizard.${kind}`)}</Button>)}
              </div>
            </div>
            <div className="space-y-1.5" role="group" aria-label={t("vehicleIntakeWizard.purposeTitle")}>
              <p className="text-sm font-medium">{t("supervisorEntry:intakePurpose")}</p>
              <div className="grid grid-cols-2 gap-2">
                {(["workshop", "inspection"] as const).map((kind) => <Button key={kind} type="button"
                  disabled={awaitingArrival} variant={purpose === kind ? "default" : "outline"} aria-pressed={purpose === kind}
                  className="h-auto whitespace-normal py-2"
                  onClick={() => { setPurpose(kind); setArrivalConfirmed(false); }}>{t(`vehicleIntakeWizard.${kind}`)}</Button>)}
              </div>
            </div>
          </div>
          {awaitingArrival && <p className="text-xs text-muted-foreground">{t("supervisorEntry:intakePendingInspection")}</p>}
        </Card>
        <VehicleEntryIdentityStep editor={editor} compact />
        <VehicleEntryConditionStep editor={editor} compact />
        <VehicleEntryReviewStep editor={editor} compact />
      </fieldset>
      <aside className="self-start xl:sticky xl:top-24" aria-label={t("supervisorEntry:intakeSummary")}>
        <Card className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t("supervisorEntry:intakeSummary")}</h2>
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium">
              {draft ? t("supervisorEntry:intakeDraft") : t(`vehicleVisit.${visit.data?.operationalStage || "needs_review"}`)}
            </span>
          </div>
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-xs text-muted-foreground">{t("vehicleIntakeWizard.plate")}</p>
            <p className="flex flex-wrap items-center gap-2"><bdi dir="ltr" className="font-mono text-xl font-bold">{selectedPlate || "—"}</bdi>
              {selectedPlate && <bdi className="text-sm text-muted-foreground">{form.vehicle.plate_country}</bdi>}</p>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm xl:grid-cols-1">
            <div><dt className="text-muted-foreground">{t("vehicleIntakeWizard.vehicleTitle")}</dt><dd dir="auto" className="break-words font-medium">{selectedVehicle || "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("supervisorEntry:customer")}</dt><dd dir="auto" className="break-words font-medium">{form.customer.name || "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("supervisorEntry:location")}</dt>
              <dd className="font-medium">{draft ? t("supervisorEntry:intakeLocationPending") : locationLabel}</dd></div>
            <div><dt className="text-muted-foreground">{t("supervisorEntry:intakeTime")}</dt>
              <dd className="font-medium"><bdi>{form.arrival_date} {form.condition.arrival_time_precision !== "date_only" && form.arrival_time}</bdi></dd></div>
          </dl>
        </Card>
      </aside>
    </div>
    <div ref={actionBarRef} data-sticky-actions="vehicle-intake" className="sticky bottom-2 z-10 space-y-2 rounded-xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur">
      {needsArrivalConfirmation && !closed && <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
        <Checkbox checked={arrivalConfirmed} disabled={busy} onCheckedChange={(checked) => setArrivalConfirmed(checked === true)} />
        {t("supervisorEntry:intakeConfirmArrival")}
      </label>}
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {draft && <Button type="button" variant="outline" disabled={busy || !canSave || closed}
          className="flex-1 gap-2 whitespace-normal sm:flex-none" onClick={() => void handleSave("Draft")}>
          <Save size={16} aria-hidden="true" />{t("vehicleIntakeWizard.draft")}
        </Button>}
        <Button type="button" disabled={busy || !canSave || closed || (needsArrivalConfirmation && !arrivalConfirmed)}
          className="flex-1 gap-2 whitespace-normal sm:flex-none"
          onClick={() => void handleSave(form.status.startsWith("Converted") ? form.status : "Issued")}>
          {saving ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
          {t(saving ? "vehicleIntakeWizard.saving" : finalLabel)}
        </Button>
      </div>
    </div>
  </div>;
}
