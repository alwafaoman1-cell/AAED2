import { needsRunningStatusBeforeIssue, vehicleRunningStatus } from "@/lib/vehicleRunningStatus";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate,useParams,useSearchParams } from "react-router-dom";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useInsuranceEmployees } from "@/hooks/useInsuranceEmployees";
import { useVehicleMakes } from "@/hooks/useVehicleMakesModels";
import { useAuth } from "@/contexts/AuthContext";
import {queryKeys} from "@/lib/queryKeys";
import {defaultVehicleEntryForm,formFromVehicleEntry,getVehicleEntry,saveVehicleEntry,saveVehicleEntrySignature,searchVehicleEntryCustomers,searchVehicleEntryVehicles,uploadVehicleEntryFiles,type VehicleEntryDamageMark,type VehicleEntryFormState} from "@/lib/vehicleEntryService";
import {toast} from "sonner";
import {useTranslation} from "react-i18next";
import {isValidE164,toE164} from "@/lib/phoneUtils";
import {initialTechnicalDeclarationForm,validateTechnicalDeclarationForm,type VehicleTechnicalDeclarationForm} from "@/lib/vehicleTechnicalDeclaration";
import {getVehicleVisitDetail} from "@/lib/vehicleVisitLifecycle";
import "@/lib/i18n/vehicleIntakeWizard";
import { canCompletePhysicalIntake, isShortPreliminaryInspection, needsPhysicalIntakeCompletion, newVehicleVisitLocation } from "@/lib/vehicleVisitIntake";
import {markDirty,markClean} from "@/lib/unsavedWork";
import {loadSupervisorIntakeSource} from "@/lib/supervisorIntakeSource";
import {useWorkflowRequirements} from "@/hooks/useWorkflowRequirements";
import { intakeReceiptError } from "@/lib/vehicleIntakeReceiptErrors";
export const ENTRY_PHOTO_SLOTS= [
  { key: "front_view", ar: "الواجهة الأمامية", en: "Front View" },
  { key: "rear_view", ar: "الواجهة الخلفية", en: "Rear View" },
  { key: "right_side", ar: "الجهة اليمنى", en: "Right Side" },
  { key: "left_side", ar: "الجهة اليسرى", en: "Left Side" },
  { key: "plate_number", ar: "رقم اللوحة", en: "Plate No." },
  { key: "odometer", ar: "قراءة العداد", en: "Odometer" },
  { key: "vin", ar: "رقم الهيكل", en: "VIN" },
  { key: "main_damage", ar: "الضرر الرئيسي", en: "Main Damage" },
] as const;

type PendingEntryPhoto = {
  category: (typeof ENTRY_PHOTO_SLOTS)[number]["key"];
  file: File;
  previewUrl: string;
};


export function useVehicleEntryEditor(options?: { workspace?: "supervisor";sourceClaimId?:string;onSaved?:(id:string)=>void }) {  const { id:routeId } = useParams();
  const onSaved=options?.onSaved;
  const id=options?.sourceClaimId?undefined:routeId;
  const [searchParams] = useSearchParams();
  const { t, i18n } = useTranslation();

  const selectedPurpose = searchParams.get("purpose") === "inspection" ? "inspection" : searchParams.get("purpose") === "workshop" ? "workshop" : null;
  const [channel,setChannelState]=useState<"cash"|"insurance"|null>(searchParams.get("channel")==="insurance"?"insurance":searchParams.get("channel")==="cash"?"cash":null);
  const [purpose,setPurposeState]=useState<"workshop"|"inspection"|null>(selectedPurpose);
  const [step,setStep]=useState(1);
  const hydratedId=useRef<string|null>(null);
  const hydratedData=useRef<unknown>(null);
  const savingRef=useRef(false);
  const navigate = useNavigate();
  const centerPath = options?.workspace === "supervisor" ? "/supervisor" : "/vehicle-entry";
  const entryBasePath = options?.workspace === "supervisor" ? "/supervisor/entry" : "/vehicle-entry";
  const qc = useQueryClient();
  const { user, profile } = useAuth();
  const workflowRequirements = useWorkflowRequirements();
  const requirementsEnabled = workflowRequirements.requirementsEnabled;
  const isEdit = !!id;
  const [form, setForm] = useState<VehicleEntryFormState>(() => {
    const initial = defaultVehicleEntryForm();
    return { ...initial, vehicle_location:newVehicleVisitLocation(selectedPurpose), insurance:{...initial.insurance,is_insurance_related:searchParams.get("channel")==="insurance"}, condition: { ...initial.condition, visit_purpose: selectedPurpose || undefined }, received_by_name: profile?.full_name || "" };
  });
  const [saving, setSaving] = useState(false);
  const savedFormBaseline=useRef(JSON.stringify(form));
  const sourceClaimId = options?.sourceClaimId || searchParams.get("claim");
  const sourceWorkOrderId = searchParams.get("work_order");
  const editorScope = JSON.stringify([profile?.tenant_id,id || null,options?.workspace || null,
    sourceClaimId,options?.workspace === "supervisor" ? sourceWorkOrderId : null]);
  const scopeRef=useRef(editorScope);
  scopeRef.current=editorScope;
  useEffect(()=>{scopeRef.current=editorScope;return()=>{if(scopeRef.current===editorScope)scopeRef.current="disposed";}},[editorScope]);
  const [draftScope,setDraftScope]=useState(editorScope);
  const needsSource = (options?.workspace === "supervisor" || Boolean(options?.sourceClaimId)) && !isEdit && Boolean(sourceClaimId || sourceWorkOrderId);
  const sourceKey = JSON.stringify([profile?.tenant_id,sourceClaimId,sourceWorkOrderId]);
  const [hydratedSourceKey,setHydratedSourceKey] = useState<string | null>(null);
  const source = useQuery({
    queryKey:["vehicle_visit","supervisor_intake_source",profile?.tenant_id,sourceClaimId,sourceWorkOrderId],
    queryFn:()=>loadSupervisorIntakeSource({claimId:sourceClaimId,workOrderId:sourceWorkOrderId}),
    enabled:needsSource && Boolean(profile?.tenant_id),retry:false,staleTime:0,
  });
  const [uploading, setUploading] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [vehicleSearch, setVehicleSearch] = useState("");
  const [deliveryDataSource, setDeliveryDataSource] = useState<"manual" | "owner" | "customer">("manual");
  const [pendingDocumentFileId, setPendingDocumentFileId] = useState<string | null>(null);
  const [pendingPhotos, setPendingPhotos] = useState<PendingEntryPhoto[]>([]);
  const [activePhotoCategory, setActivePhotoCategory] = useState<PendingEntryPhoto["category"]>("front_view");
  const pendingPhotosRef = useRef<PendingEntryPhoto[]>([]);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const { data: insuranceEmployees = [] } = useInsuranceEmployees(form.insurance_company_id || undefined);
  const { data: vehicleMakes = [] } = useVehicleMakes();
  useEffect(()=>{
    if(draftScope===editorScope) return;
    pendingPhotosRef.current.forEach(photo=>URL.revokeObjectURL(photo.previewUrl));
    pendingPhotosRef.current=[];
    setPendingPhotos([]);setPendingDocumentFileId(null);
    setCustomerSearch("");setVehicleSearch("");setDeliveryDataSource("manual");
    setActivePhotoCategory("front_view");
    if(photoInputRef.current) photoInputRef.current.value="";
    if(documentInputRef.current) documentInputRef.current.value="";
    const base=defaultVehicleEntryForm();
    const fresh:VehicleEntryFormState={...base,vehicle_location:newVehicleVisitLocation(selectedPurpose),received_by_name:profile?.full_name||"",insurance:{...base.insurance,is_insurance_related:searchParams.get("channel")==="insurance"},condition:{...base.condition,visit_purpose:selectedPurpose||undefined}};
    savedFormBaseline.current=JSON.stringify(fresh);
    setForm(fresh);setStep(1);setSaving(false);setUploading(false);
    savingRef.current=false;hydratedId.current=null;hydratedData.current=null;
    setHydratedSourceKey(null);setDraftScope(editorScope);
    setChannelState(searchParams.get("channel")==="insurance"?"insurance":searchParams.get("channel")==="cash"?"cash":null);
    setPurposeState(selectedPurpose);
  },[draftScope,editorScope,profile?.full_name,searchParams,selectedPurpose]);
  useEffect(()=>{
    if(draftScope!==editorScope || !needsSource || !source.data || hydratedSourceKey===sourceKey) return;
    setHydratedSourceKey(sourceKey);
    if(source.data.existingEntryId){if(onSaved)onSaved(source.data.existingEntryId);else navigate(`/supervisor/entry/${source.data.existingEntryId}/complete`,{replace:true});return;}
    if(!source.data.form) return;
    const initial:VehicleEntryFormState={...source.data.form,vehicle_location:newVehicleVisitLocation(selectedPurpose),received_by_name:profile?.full_name||"",condition:{...source.data.form.condition,visit_purpose:selectedPurpose||undefined}};
    savedFormBaseline.current=JSON.stringify(initial);
    setForm(initial);
    setChannelState(source.data.channel);
  },[needsSource,source.data,sourceKey,hydratedSourceKey,navigate,profile?.full_name,selectedPurpose,draftScope,editorScope,onSaved]);

  const detail = useQuery({
    queryKey: [...queryKeys.vehicleEntries.detail(id),profile?.tenant_id],
    queryFn: async () => {
      const entry=await getVehicleEntry(id!);
      if(entry && entry.tenant_id!==profile?.tenant_id) throw new Error(t("vehicleIntakeWizard.saveFailed"));
      return entry;
    },
    enabled: isEdit && Boolean(profile?.tenant_id),
    staleTime: 60_000,
  });

  useEffect(() => {
    const pristine=JSON.stringify(form)===savedFormBaseline.current && !pendingPhotos.length && !pendingDocumentFileId;
    if (draftScope===editorScope && detail.data && (hydratedId.current!==id || (hydratedData.current!==detail.data && pristine))) {
      const hydrated=formFromVehicleEntry(detail.data);
      savedFormBaseline.current=JSON.stringify(hydrated);
      setForm(hydrated);
      setPurposeState(detail.data.vehicle_condition?.visit_purpose || null);
      setChannelState(detail.data.insurance_claim_id || detail.data.insurance_snapshot?.is_insurance_related || detail.data.insurance_company_id ? "insurance":"cash");
      hydratedId.current=id!;
      hydratedData.current=detail.data;
    }
  }, [detail.data,id,form,pendingPhotos.length,pendingDocumentFileId,draftScope,editorScope]);

  useEffect(() => {
    pendingPhotosRef.current = pendingPhotos;
  }, [pendingPhotos]);

  useEffect(() => () => {
    pendingPhotosRef.current.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
  }, []);

  useEffect(()=>{
    const scope=`vehicle-intake:${id || "new"}`;
    if(JSON.stringify(form)!==savedFormBaseline.current || pendingPhotos.length || pendingDocumentFileId) markDirty(scope);
    else markClean(scope);
    return ()=>markClean(scope);
  },[form,id,pendingPhotos.length,pendingDocumentFileId]);

  const visit=useQuery({queryKey:["vehicle_visit","intake_stage",profile?.tenant_id,id],queryFn:()=>getVehicleVisitDetail(id!,{includeOperationalFile:false}),enabled:isEdit && Boolean(profile?.tenant_id),staleTime:30_000});
  const customerResults = useQuery({
    queryKey: ["vehicle_entry_customer_search", profile?.tenant_id, customerSearch],
    queryFn: () => searchVehicleEntryCustomers(customerSearch),
    enabled: Boolean(profile?.tenant_id) && customerSearch.trim().length >= 2,
    staleTime: 30_000,
  });

  const vehicleResults = useQuery({
    queryKey: ["vehicle_entry_vehicle_search", profile?.tenant_id, vehicleSearch],
    queryFn: () => searchVehicleEntryVehicles(vehicleSearch),
    enabled: Boolean(profile?.tenant_id) && vehicleSearch.trim().length >= 2,
    staleTime: 30_000,
  });
  const supplementalEntryMedia = (((detail.data as any)?.vehicle_media || []) as any[]).filter(
    (media) => media.media_type !== "image" || !ENTRY_PHOTO_SLOTS.some((slot) => slot.key === media.category),
  );

  const patch = (next: Partial<VehicleEntryFormState>) => setForm((prev) => ({ ...prev, ...next }));
  const patchCustomer = (next: Partial<VehicleEntryFormState["customer"]>) => setForm((prev) => {
    const customer = { ...prev.customer, ...next };
    // On a new visit, changing the phone selects a different visitor. Never
    // update the previously selected person's registry record implicitly.
    const visitorChanged = !prev.id && next.phone !== undefined &&
      toE164(next.phone) !== toE164(prev.customer.phone);
    if (visitorChanged) customer.customer_code = "";
    const deliveredBy = prev.delivered_by.delivery_type === "owner" ? {
      ...prev.delivered_by,
      full_name: customer.name,
      phone: customer.phone,
      id_number: customer.id_number,
      relation: "مالك المركبة",
    } : prev.delivered_by;
    return { ...prev, ...(visitorChanged ? { customer_id: null, customer_phone_before_edit: undefined } : {}), customer, delivered_by: deliveredBy };
  });
  const patchVehicle = (next: Partial<VehicleEntryFormState["vehicle"]>) => setForm((prev) => {
    const vehicle = { ...prev.vehicle, ...next };
    // PlateInput reports its parsed value on mount as well as user edits.
    // Vehicle identity must never rewrite the person handing over this visit
    // or create a false dirty draft that blocks canonical realtime refresh.
    return { ...prev, vehicle };
  });
  const patchInsurance = (next: Partial<VehicleEntryFormState["insurance"]>) => setForm((prev) => ({ ...prev, insurance: { ...prev.insurance, ...next } }));
  const patchDeliveredBy = (next: Partial<VehicleEntryFormState["delivered_by"]>) => setForm((prev) => ({ ...prev, delivered_by: { ...prev.delivered_by, ...next } }));
  const patchCondition = (next: Partial<VehicleEntryFormState["condition"]>) => setForm((prev) => ({ ...prev, condition: { ...prev.condition, ...next } }));
  const patchContents = (next: Partial<VehicleEntryFormState["contents"]>) => setForm((prev) => ({ ...prev, contents: { ...prev.contents, ...next } }));

  const entryProgress = { vehicle_location: form.vehicle_location, vehicle_condition: form.condition };
  const isPreliminaryInspection = purpose === "inspection" && (!form.id || isShortPreliminaryInspection(entryProgress));
  const isCompletingPhysicalIntake = canCompletePhysicalIntake(entryProgress);
  const canSave = useMemo(() => {
    return Boolean(profile?.tenant_id) && draftScope===editorScope && (!needsSource || (hydratedSourceKey===sourceKey && !source.error && !source.data?.existingEntryId)) && !!channel && !!purpose && !!form.arrival_date && !!form.arrival_time && (!requirementsEnabled || isPreliminaryInspection || !!form.delivered_by.full_name.trim()) && (!!form.customer_id || !!form.customer.customer_code || isValidE164(toE164(form.customer.phone))) && (!!form.vehicle_id || (!!form.vehicle.plate_number.trim() && !!form.vehicle.make.trim()));
  }, [form,channel,purpose,needsSource,hydratedSourceKey,sourceKey,source.error,source.data,draftScope,editorScope,profile?.tenant_id,requirementsEnabled,isPreliminaryInspection]);

  function chooseDeliveredBy(type: VehicleEntryFormState["delivered_by"]["delivery_type"]) {
    if (type === "owner") {
      setDeliveryDataSource("owner");
      patch({ arrival_method: "العميل أحضر المركبة" });
      patchDeliveredBy({
        delivery_type: type,
        full_name: form.customer.name,
        phone: form.customer.phone,
        id_number: form.customer.id_number,
        relation: "العميل/مالك المركبة",
        towing_company: "",
        towing_plate: "",
      });
      return;
    }
    if (type === "tow") {
      setDeliveryDataSource("manual");
      patch({ arrival_method: "وصلت بواسطة رافعة" });
      patchDeliveredBy({
        delivery_type: type,
        full_name: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.full_name,
        phone: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.phone,
        id_number: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.id_number,
        relation: "سائق رافعة",
      });
      return;
    }
    setDeliveryDataSource("manual");
    patch({ arrival_method: "سائق أحضر المركبة" });
    patchDeliveredBy({
      delivery_type: type,
      full_name: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.full_name,
      phone: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.phone,
      id_number: form.delivered_by.delivery_type === "owner" ? "" : form.delivered_by.id_number,
      relation: "سائق",
      towing_company: "",
      towing_plate: "",
    });
  }

  function stageEntryPhoto(category: PendingEntryPhoto["category"], file?: File | null) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error(t("vehicleIntakeWizard.invalidImage"));
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setPendingPhotos((previous) => {
      const replaced = previous.find((photo) => photo.category === category);
      if (replaced) URL.revokeObjectURL(replaced.previewUrl);
      return [...previous.filter((photo) => photo.category !== category), { category, file, previewUrl }];
    });
  }

  function removePendingPhoto(category: PendingEntryPhoto["category"]) {
    setPendingPhotos((previous) => {
      const removed = previous.find((photo) => photo.category === category);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return previous.filter((photo) => photo.category !== category);
    });
  }

  const initialTechnical=initialTechnicalDeclarationForm({vehicle_snapshot:form.vehicle,insurance_snapshot:form.insurance},profile?.full_name || "");
  const technicalDraft=form.technical_declaration?.form || initialTechnical;
  const technicalIdentityChanged=["claim_number","registration_number","make_model"].some(key=>technicalDraft[key as keyof VehicleTechnicalDeclarationForm]!==initialTechnical[key as keyof VehicleTechnicalDeclarationForm]);
  // A new intake has one identity source. A saved declaration is historical and
  // is not silently rewritten merely because another page changed a plate/name.
  const technicalForm=form.id ? technicalDraft : {...technicalDraft,claim_number:initialTechnical.claim_number,registration_number:initialTechnical.registration_number,make_model:initialTechnical.make_model,
    signature_data_url:technicalIdentityChanged?"":technicalDraft.signature_data_url};
  function setTechnicalForm(next:VehicleTechnicalDeclarationForm) {
    patch({technical_declaration:{form:next,revision:form.technical_declaration?.revision ?? null}});
  }
  function setChannel(next:"cash"|"insurance") {
    if (form.insurance_claim_id || form.work_order_id) return;
    setChannelState(next);
    patch({insurance_company_id:next==="cash"?null:form.insurance_company_id,insurance:next==="cash"?defaultVehicleEntryForm().insurance:{...form.insurance,is_insurance_related:true}});
  }
  function setPurpose(next:"workshop"|"inspection") {
    if (form.id && form.condition.preliminary_inspection) return;
    setPurposeState(next); patchCondition({visit_purpose:next});
    if (!form.id) patch({vehicle_location:newVehicleVisitLocation(next)});
  }
  function goNext() {
    if ((step===1 && (!channel||!purpose)) || (step===2 && !canSave)) {toast.error(t("vehicleIntakeWizard.required"));return;}
    try {if(step===3 && !isPreliminaryInspection) validateTechnicalDeclarationForm(technicalForm);}catch(error){toast.error((error as Error).message);return;}
    setStep(Math.min(4,step+1));
  }
  async function handleSave(status = form.status) {
    if(savingRef.current) return;
    if (needsPhysicalIntakeCompletion(entryProgress) && !isPreliminaryInspection && !isCompletingPhysicalIntake) {
      toast.error(intakeReceiptError("CUSTODY_INTAKE_COMPLETION_REQUIRED").message);
      return;
    }
    const completesIntake = isCompletingPhysicalIntake && status !== "Draft";
    const targetStatus = isCompletingPhysicalIntake && status === "Draft" ? form.status : status;
    if (requirementsEnabled && (needsRunningStatusBeforeIssue(form, targetStatus)
      || (completesIntake && vehicleRunningStatus(form.condition.running_status) === "unknown"))) {
      toast.error(t("vehicleIntakeWizard.runningStatusRequired"));
      return;
    }
    if (!canSave) {
      toast.error(t("vehicleIntakeWizard.required"));
      return;
    }
    savingRef.current=true;
    setSaving(true);
    const savingScope=editorScope;
    try {
      const customerPhoneWasEdited = form.customer_id &&
        form.customer_phone_before_edit !== undefined &&
        form.customer.phone.trim() !== (form.customer_phone_before_edit || "").trim();
      const condition = isPreliminaryInspection ? { ...form.condition, preliminary_inspection: true }
        : completesIntake ? { ...form.condition, physical_intake_completed: true } : form.condition;
      const saved = await saveVehicleEntry({ ...form, status: targetStatus, condition,
        technical_declaration: isPreliminaryInspection ? undefined : { form: technicalForm, revision: form.technical_declaration?.revision ?? null } }, user?.id);
      if(scopeRef.current!==savingScope) return;
      // Retain the committed identity even when a later attachment/read-back fails.
      const savedState=formFromVehicleEntry({...saved,damage_marks:form.damage_marks});
      savedFormBaseline.current=JSON.stringify(savedState);
      setForm(savedState);
      let documentLinkWarning = Boolean(pendingDocumentFileId && !profile?.tenant_id);
      const savedDocumentFileId = pendingDocumentFileId;
      if (savedDocumentFileId && profile?.tenant_id) {
        try {
          const { linkDocumentFile } = await import("@/lib/documentExtraction/persistence");
          await linkDocumentFile({ tenantId: profile.tenant_id, fileId: savedDocumentFileId, entityType: "vehicle_entry", entityId: saved.id });
          if(scopeRef.current!==savingScope) return;
          setPendingDocumentFileId(null);
        } catch {
          documentLinkWarning = true;
        }
      }
      if (pendingPhotos.length) {
        try {
          for (const photo of pendingPhotos) {
            if(scopeRef.current!==savingScope) return;
            await uploadVehicleEntryFiles({
              entryId: saved.id,
              files: [photo.file],
              kind: "entry_photo",
              category: photo.category,
              uploadedBy: user?.id,
            });
            if(scopeRef.current!==savingScope) return;
            setPendingPhotos(previous=>previous.filter(item=>item!==photo));
            URL.revokeObjectURL(photo.previewUrl);
          }
          pendingPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
          setPendingPhotos([]);
        } catch (uploadError: any) {
          if(scopeRef.current!==savingScope) return;
          setForm(savedState);
          qc.setQueryData(queryKeys.vehicleEntries.detail(saved.id), saved);
          await qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
          toast.error(`${t("vehicleIntakeWizard.partialPhotos")}: ${uploadError?.message || uploadError}`);
          return;
        }
      }
      const refreshed = await getVehicleEntry(saved.id);
      if(scopeRef.current!==savingScope) return;
      if (
        !refreshed || refreshed.id !== saved.id || refreshed.tenant_id !== saved.tenant_id ||
        !refreshed.entry_number || refreshed.entry_number !== saved.entry_number ||
        (form.id && form.entry_number && refreshed.entry_number !== form.entry_number) ||
        refreshed.status !== targetStatus || (isPreliminaryInspection && !isShortPreliminaryInspection(refreshed))
        || (completesIntake && (refreshed.vehicle_condition?.physical_intake_completed !== true || refreshed.vehicle_location !== "داخل الورشة"))
      ) {
        throw new Error(t("vehicleIntakeWizard.saveFailed"));
      }
      qc.setQueryData(queryKeys.vehicleEntries.detail(saved.id), refreshed);
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all }),
        qc.invalidateQueries({ queryKey: ["vehicle_visit"] }),
        qc.invalidateQueries({ queryKey: ["insurance_claims"] }),
        qc.invalidateQueries({ queryKey: ["job_orders"] }),
      ]);
      if(scopeRef.current!==savingScope) return;
      if (!form.customer_id || customerPhoneWasEdited) {
        void Promise.allSettled([
          qc.invalidateQueries({ queryKey: queryKeys.customers.all }),
          qc.invalidateQueries({ queryKey: queryKeys.vehicles.all }),
          qc.invalidateQueries({ queryKey: queryKeys.vehicle360.all }),
        ]);
      }
      toast.success(t(targetStatus === "Draft" ? "vehicleIntakeWizard.draftSaved" : "vehicleIntakeWizard.saved"));
      if (documentLinkWarning && savedDocumentFileId) toast.warning(
        `${t("vehicleIntakeWizard.documentNotLinked")} ${savedDocumentFileId}`,
        { duration: Infinity, action: { label: t("vehicleIntakeWizard.linkRetry"), onClick: () => {
          if (!profile?.tenant_id) { toast.error(t("vehicleIntakeWizard.tenantMissing")); return; }
          void import("@/lib/documentExtraction/persistence").then(({ linkDocumentFile }) =>
            linkDocumentFile({ tenantId: profile.tenant_id, fileId: savedDocumentFileId, entityType: "vehicle_entry", entityId: saved.id }))
            .then(() => toast.success(t("vehicleIntakeWizard.documentLinked")))
            .catch(() => toast.error(t("vehicleIntakeWizard.documentNotLinked")));
        } } },
      );
      if(options?.onSaved)options.onSaved(saved.id);
      else navigate(`${entryBasePath}/${saved.id}${options?.workspace === "supervisor" ? "/complete" : ""}`, { replace: true });
    } catch (error: any) {
      if(scopeRef.current!==savingScope) return;
      if (error?.savedEntry?.id) {
        const savedEntry = error.savedEntry;
        patch({
          id: savedEntry.id,
          entry_number: savedEntry.entry_number,
          customer_id: savedEntry.customer_id,
          vehicle_id: savedEntry.vehicle_id,
        });
        qc.setQueryData(queryKeys.vehicleEntries.detail(savedEntry.id), savedEntry);
        void qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
      }
      const message = String(error?.message || error);
      if (String(error?.code || "").match(/^VEHICLE_INTAKE_(CUSTOMER|PHONE)_/)) setStep(2);
      toast.error(`${t("vehicleIntakeWizard.saveFailed")}: ${message}`);
    } finally {
      if(scopeRef.current===savingScope){savingRef.current=false;setSaving(false);}
    }
  }

  function selectCustomer(customer: any) {
    patch({
      customer_id: customer.id,
      customer_phone_before_edit: customer.phone ?? null,
      customer: {
        ...form.customer,
        customer_code: customer.customer_code || "",
        name: customer.name || "",
        phone: customer.phone || "",
        email: customer.email || "",
        address: customer.address || "",
        id_number: customer.id_number || "",
      },
      delivered_by: form.delivered_by.delivery_type === "owner" ? {
        ...form.delivered_by,
        full_name: customer.name || "",
        phone: customer.phone || "",
        id_number: customer.id_number || "",
        relation: "العميل/مالك المركبة",
      } : form.delivered_by,
    });
    setCustomerSearch("");
    toast.success(t("vehicleIntakeWizard.customerSelected"));
  }

  function selectVehicle(vehicle: any) {
    patch({
      vehicle_id: vehicle.id,
      vehicle: {
        ...form.vehicle,
        plate_number: vehicle.plate_number || "",
        plate_letters: vehicle.plate_letters || "",
        plate_country: vehicle.plate_country || "OM",
        make: vehicle.brand || "",
        model: vehicle.model || "",
        year: vehicle.year ? String(vehicle.year) : "",
        color: vehicle.color || "",
        vin: vehicle.vin_number || vehicle.vin || "",
        mileage: vehicle.mileage != null && String(vehicle.mileage).trim() !== "" ? String(vehicle.mileage) : "",
        current_owner_name: vehicle.customers?.name || form.vehicle.current_owner_name,
      },
    });
    setVehicleSearch("");
    toast.success(t("vehicleIntakeWizard.vehicleSelected"));
  }

  function addDamageMark() {
    const next: VehicleEntryDamageMark = {
      mark_number: form.damage_marks.length + 1,
      damage_type: t("vehicleIntakeWizard.damageDefault"),
      vehicle_part: "",
      description: "",
      related_to_incident: true,
      expected_action: "",
      notes: "",
    };
    patch({ damage_marks: [...form.damage_marks, next] });
  }

  function updateDamageMark(index: number, next: Partial<VehicleEntryDamageMark>) {
    patch({ damage_marks: form.damage_marks.map((mark, i) => (i === index ? { ...mark, ...next } : mark)) });
  }

  function removeDamageMark(index: number) {
    patch({ damage_marks: form.damage_marks.filter((_, i) => i !== index).map((m, i) => ({ ...m, mark_number: i + 1 })) });
  }

  function addDamageAt(x: number, y: number) {
    patch({
      damage_marks: [
        ...form.damage_marks,
        {
          mark_number: form.damage_marks.length + 1,
          damage_type: t("vehicleIntakeWizard.visibleDamageDefault"),
          vehicle_part: "",
          description: "",
          related_to_incident: true,
          expected_action: "",
          notes: "",
          x,
          y,
          color: "#dc2626",
        },
      ],
    });
  }

  async function handleUpload(files: FileList | null, kind: "entry_photo" | "damage_photo" | "document") {
    if (!files?.length) return;
    if (!form.id) {
      toast.error(t("vehicleIntakeWizard.saveBeforeFiles"));
      return;
    }
    setUploading(true);
    try {
      await uploadVehicleEntryFiles({
        entryId: form.id,
        files: Array.from(files),
        kind,
        category: kind === "document" ? "entry_document" : kind,
        uploadedBy: user?.id,
      });
      await qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.detail(form.id) });
      await qc.invalidateQueries({ queryKey: ["vehicle-intake-receipts", form.id] });
      toast.success(t("vehicleIntakeWizard.filesSaved"));
    } catch (error: any) {
      toast.error(error?.message || t("vehicleIntakeWizard.filesFailed"));
    } finally {
      setUploading(false);
      if (photoInputRef.current) photoInputRef.current.value = "";
      if (documentInputRef.current) documentInputRef.current.value = "";
    }
  }

  async function handleSignature(role: "delivered_by" | "receiver", dataUrl: string) {
    if (isPreliminaryInspection || needsPhysicalIntakeCompletion(entryProgress)) {
      toast.error(intakeReceiptError("CUSTODY_INTAKE_COMPLETION_REQUIRED").message);
      return;
    }
    if (JSON.stringify(form)!==savedFormBaseline.current || pendingPhotos.length>0 || pendingDocumentFileId) {
      toast.error(i18n.language.startsWith("en") ? "Save your changes before signing." : "احفظ التعديلات قبل التوقيع.");
      return;
    }
    if (!form.id) {
      toast.error(t("vehicleIntakeWizard.saveBeforeSignature"));
      return;
    }
    try {
      await saveVehicleEntrySignature({
        entryId: form.id,
        revision: form.intake_revision,
        role,
        signatureDataUrl: dataUrl,
        signerName: role === "delivered_by" ? form.delivered_by.full_name : form.received_by_name,
        signerPhone: role === "delivered_by" ? form.delivered_by.phone : "",
        signerTitle: role === "delivered_by" ? form.delivered_by.relation : "Receiver",
        userId: user?.id,
      });
      await qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.detail(form.id) });
      toast.success(t("vehicleIntakeWizard.signatureSaved"));
    } catch (error: any) {
      toast.error(error?.message || t("vehicleIntakeWizard.signatureFailed"));
    }
  }


return {channel,purpose,step,setStep,setChannel,setPurpose,goNext,technicalForm,setTechnicalForm,visit,form,patch,patchCustomer,patchVehicle,patchInsurance,patchDeliveredBy,patchCondition,patchContents,chooseDeliveredBy,deliveryDataSource,setDeliveryDataSource,customerSearch,setCustomerSearch,vehicleSearch,setVehicleSearch,customerResults,vehicleResults,selectCustomer,selectVehicle,insuranceEmployees,vehicleMakes,detail,pendingPhotos,photoInputRef,documentInputRef,stageEntryPhoto,activePhotoCategory,setActivePhotoCategory,removePendingPhoto,uploading,handleUpload,handleSignature,supplementalEntryMedia,addDamageAt,addDamageMark,updateDamageMark,removeDamageMark,setPendingDocumentFileId,saving,handleSave,canSave,isEdit,isPreliminaryInspection,isCompletingPhysicalIntake,navigate,user,profile,setForm,centerPath,entryBasePath,source,needsSource,requirementsEnabled,workflowRequirements,sourceReady:!needsSource || hydratedSourceKey===sourceKey,hasDraftChanges:JSON.stringify(form)!==savedFormBaseline.current || pendingPhotos.length>0 || Boolean(pendingDocumentFileId)};
}
export type VehicleEntryEditor=ReturnType<typeof useVehicleEntryEditor>;

