import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Section } from "./VehicleEntryFields";
import type { VehicleEntryEditor } from "@/hooks/useVehicleEntryEditor";
import AiExtractButton from "@/components/ai/AiExtractButton";
import { FileSearch } from "lucide-react";
import { toast } from "sonner";
import { isDocumentWorkerEnabled } from "@/lib/documentExtraction/config";
import "@/lib/i18n/vehicleIntakeWizard";

export function VehicleEntryExtraction({ editor, variant, onBusyChange }: {
  editor: VehicleEntryEditor;
  variant?: "supervisor";
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const { form, patchCustomer, patchVehicle, patchInsurance, setPendingDocumentFileId, vehicleMakes, saving } = editor;
  const supervisor = variant === "supervisor";
  const workerReady = !supervisor || isDocumentWorkerEnabled();
  const actions = (
        <AiExtractButton
          schema="insurance_claim"
          expectedDocumentType="auto"
          vehicleMakes={vehicleMakes.map((make) => make.name)}
          label={t(supervisor ? "vehicleIntakeWizard.views.extractionFiles" : "vehicleIntakeWizard.views.extractionButton")}
          hint={supervisor ? undefined : t("vehicleIntakeWizard.noAutoSave")}
          sourceLayout={supervisor ? "camera-and-files" : "all"}
          size={supervisor ? "lg" : "sm"}
          disabled={supervisor && (!workerReady || saving)}
          onBusyChange={onBusyChange}
          onExtracted={(data, document) => {
            if (document) {
              setPendingDocumentFileId(document.fileId);
              if (Object.keys(data).length === 0) {
                toast.info(t("vehicleIntakeWizard.views.documentStaged"));
                return;
              }
              const existingVehicle = document.result.matches.find((match) => match.entity === "vehicle" && match.exact);
              if (existingVehicle) toast.warning(t("vehicleIntakeWizard.views.existingVehicleFound"));
            }
            // Apply only supplied, reviewed fields. Never guess missing identities,
            // replace selected records or infer the service channel from a document.
            const customer: Partial<typeof form.customer> = {};
            const vehicle: Partial<typeof form.vehicle> = {};
            const insurance: Partial<typeof form.insurance> = {};
            for (const [source, target] of [["owner_name", "name"], ["owner_phone", "phone"], ["owner_id", "id_number"]] as const) {
              const value = typeof data[source] === "string" ? data[source].trim() : "";
              if (value && value !== form.customer[target]) customer[target] = value;
            }
            for (const key of ["plate_number", "plate_letters", "plate_country", "make", "model", "year", "color", "vin"] as const) {
              const value = typeof data[key] === "string" ? data[key].trim() : "";
              if (value && value !== form.vehicle[key]) vehicle[key] = value;
            }
            for (const [source, target] of [["insurance_company", "company_name"], ["claim_number", "claim_number"], ["lpo_number", "lpo_number"]] as const) {
              const value = typeof data[source] === "string" ? data[source].trim() : "";
              if (value && value !== form.insurance[target]) insurance[target] = value;
            }
            let applied = false;
            if (Object.keys(customer).length) {
              if (form.customer_id) toast.warning(t("vehicleIntakeWizard.views.extractionCustomerLocked"));
              else { patchCustomer(customer); applied = true; }
            }
            if (Object.keys(vehicle).length) {
              if (form.vehicle_id) toast.warning(t("vehicleIntakeWizard.views.extractionVehicleLocked"));
              else { patchVehicle(vehicle); applied = true; }
            }
            if (Object.keys(insurance).length) {
              if (!form.insurance.is_insurance_related) toast.warning(t("vehicleIntakeWizard.views.extractionInsuranceSkipped"));
              else { patchInsurance(insurance); applied = true; }
            }
            if (applied) toast.success(t("vehicleIntakeWizard.extracted"));
            else toast.info(t("vehicleIntakeWizard.views.extractionNoChanges"));
          }}
        />
  );

  if (supervisor) {
    return (
      <section aria-labelledby={titleId} className="space-y-3 rounded-lg border bg-card p-3 sm:p-4">
        <h2 id={titleId} className="flex items-center gap-2 text-sm font-semibold">
          <FileSearch aria-hidden="true" className="size-4 text-primary" />
          {t("vehicleIntakeWizard.views.extractionTitle")}
        </h2>
        {actions}
        {!workerReady && <p className="text-sm text-muted-foreground">{t("vehicleIntakeWizard.views.extractionUnavailable")}</p>}
      </section>
    );
  }

  return (
    <Section title={t("vehicleIntakeWizard.extraction")} desc={t("vehicleIntakeWizard.views.extractionHint")}>
      {actions}
    </Section>
  );
}

