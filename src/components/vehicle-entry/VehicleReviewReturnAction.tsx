import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { VehicleRunningStatusField } from "./VehicleRunningStatusField";
import { parseVehicleOdometer, type VehicleRunningStatus } from "@/lib/vehicleRunningStatus";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { formatWorkshopDateTimeInput, parseWorkshopDateTimeInput } from "@/lib/vehicleVisitManager";

/** A separate arrival; never reopen or reuse the delivered visit's signature. */
export function VehicleReviewReturnAction({ entryId, cancelledClaim, onRegistered }: {
  entryId: string;
  cancelledClaim?: { id: string; signedAt: string };
  onRegistered?: () => void;
}) {
  const { hasRole } = useAuth();
  const { i18n } = useTranslation();
  const { requirementsEnabled } = useWorkflowRequirements();
  const navigate = useNavigate();
  const damageChoiceId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const request = useRef(crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [condition, setCondition] = useState("");
  const [notes, setNotes] = useState("");
  const [person, setPerson] = useState("");
  const [arrived, setArrived] = useState(false);
  const [mileage, setMileage] = useState("");
  const [runningStatus, setRunningStatus] = useState<VehicleRunningStatus>("unknown");
  const [newDamage, setNewDamage] = useState<boolean | null>(null);
  const [newDamageNotes, setNewDamageNotes] = useState("");
  const [returnAtInput, setReturnAtInput] = useState("");
  const odometer = parseVehicleOdometer(mileage);
  const invalidInput = (mileage.trim() !== "" && odometer === null);
  const missingRequirements = person.trim().length < 2 || reason.trim().length < 5 || condition.trim().length < 3 || odometer === null || runningStatus === "unknown" || newDamage === null || (newDamage && newDamageNotes.trim().length < 3);
  const text = (ar: string, en: string) => i18n.language.startsWith("en") ? en : ar;
  if (cancelledClaim ? !hasRole("admin", "manager") : !hasRole("admin", "manager", "supervisor", "insurance")) return null;
  const title = cancelledClaim ? text("تسجيل عودة بعد الإلغاء", "Register return after cancellation") : text("إعادة دخول للمراجعة", "Return for review");
  const saveLabel = cancelledClaim ? text("حفظ الدخول الجديد", "Save new intake") : text("تسجيل زيارة المراجعة", "Register review visit");
  const savingLabel = text("جارٍ الحفظ…", "Saving…");
  const arrivalLabel = text("تاريخ ووقت العودة الفعلية بتوقيت عُمان", "Actual return date and time in Oman");
  const arrivalConfirmation = cancelledClaim
    ? text("أؤكد أن المركبة خرجت ثم عادت فعليًا إلى الورشة في الوقت المحدد", "I confirm the vehicle left and physically returned to the workshop at the time entered")
    : text("أؤكد وصول المركبة فعليًا للورشة", "I confirm the vehicle has physically arrived");
  let occurredAt: string | null = null;
  if (cancelledClaim && returnAtInput) {
    try {
      const entered = parseWorkshopDateTimeInput(returnAtInput);
      const arrivalTime = Date.parse(entered);
      const signedAt = Date.parse(cancelledClaim.signedAt);
      if (arrivalTime > signedAt && arrivalTime <= Date.now()) occurredAt = entered;
    } catch {
      // Keep submission disabled while the user is still entering the time.
    }
  }
  async function save() {
    if (lock.current || !arrived || invalidInput || (cancelledClaim && !occurredAt) || (requirementsEnabled && missingRequirements)) return;
    lock.current = true; setBusy(true);
    try {
      const rpc = cancelledClaim ? "create_cancelled_claim_vehicle_return" : "create_vehicle_review_return";
      const { data, error } = await supabase.rpc(rpc as any, {
        p_source_entry_id: entryId, p_request_id: request.current, p_reason: reason.trim(),
        p_condition: condition.trim(), p_notes: notes.trim(), p_delivered_by: person.trim(), p_confirm_arrival: arrived,
        p_mileage: odometer, p_running_status: runningStatus, p_new_damage: newDamage, p_new_damage_notes: newDamage ? newDamageNotes.trim() : "",
        ...(cancelledClaim ? { p_occurred_at: occurredAt } : {}),
      } as any);
      if (error) throw error;
      const result = data as unknown as { entry_id: string; existing: boolean; requirements_exception_id?: string | null } | null;
      if (!result?.entry_id || result.entry_id === entryId) throw new Error("REVIEW_RETURN_SAVE_NOT_CONFIRMED");
      const read = await supabase.from("vehicle_entries")
        .select("vehicle_condition,vehicle_snapshot,custody_receipt_required,insurance_claim_id,converted_claim_id,vehicle_location")
        .eq("id", result.entry_id).single();
      if (read.error) throw read.error;
      const row = read.data as unknown as {
        vehicle_condition: Record<string, any>; vehicle_snapshot?: Record<string, unknown>; custody_receipt_required: boolean;
        insurance_claim_id?: string | null; converted_claim_id?: string | null; vehicle_location?: string | null;
      };
      const context = cancelledClaim ? row.vehicle_condition?.cancelled_claim_return : row.vehicle_condition?.review_return;
      if (context?.source_entry_id !== entryId || !row.custody_receipt_required) throw new Error("REVIEW_RETURN_SAVE_NOT_CONFIRMED");
      if (cancelledClaim && (
        context.source_claim_id !== cancelledClaim.id
        || Date.parse(context.source_handover_signed_at) !== Date.parse(cancelledClaim.signedAt)
        || (row.insurance_claim_id || row.converted_claim_id) !== cancelledClaim.id
        || (row.converted_claim_id && row.converted_claim_id !== cancelledClaim.id)
        || (!result.existing && (row.vehicle_location !== "داخل الورشة" || Date.parse(context.arrived_at) !== Date.parse(occurredAt!)))
      )) throw new Error("REVIEW_RETURN_SAVE_NOT_CONFIRMED");
      if (!result.existing && missingRequirements && (!result.requirements_exception_id || context.requirements_exception_id !== result.requirements_exception_id)) throw new Error("REVIEW_RETURN_SAVE_NOT_CONFIRMED");
      const readMileage = (value: unknown) => value == null ? null : Number(value);
      if (!result.existing && (readMileage(context.mileage) !== odometer || readMileage(row.vehicle_snapshot?.mileage) !== odometer || context.running_status !== runningStatus || row.vehicle_condition.running_status !== runningStatus
        || context.new_damage !== newDamage || (context.new_damage_notes || "") !== (newDamage ? newDamageNotes.trim() : ""))) throw new Error("REVIEW_RETURN_SAVE_NOT_CONFIRMED");
      toast.success(cancelledClaim
        ? result.existing
          ? text("تم فتح زيارة العودة المسجلة", "Opened the recorded return visit")
          : text("حُفظ الدخول الجديد على المطالبة نفسها. أرسل نموذج الدخول للتوقيع الجديد.", "The new intake was saved against the same claim. Send the intake for a new signature.")
        : result.existing ? text("تم فتح زيارة المراجعة الموجودة؛ لم تُغيّر بياناتها", "Opened the existing review visit; its details were not changed") : result.requirements_exception_id ? text("حُفظ نموذج المراجعة باستثناء تشغيلي موثّق", "Review intake saved with an audited workflow exception") : text("حُفظ نموذج المراجعة بانتظار توقيع العميل واعتماده", "Review intake saved, awaiting the customer signature before approval"));
      onRegistered?.();
      setOpen(false); navigate(`/vehicle-entry/${result.entry_id}`);
    } catch {
      toast.error(cancelledClaim
        ? text("تعذّر تأكيد حفظ العودة. حدّث الزيارة وتحقق من تاريخ العودة ورابط المطالبة قبل المحاولة مجددًا.", "Could not verify the return. Refresh the visit and check the return date and claim link before retrying.")
        : text("تعذر تأكيد حفظ زيارة المراجعة. تحقق من التسليم السابق والصلاحيات ثم أعد المحاولة", "Could not confirm the review visit. Check the previous finalized delivery and permissions, then retry"));
    } finally { lock.current = false; setBusy(false); }
  }
  return <><Button variant="outline" className={cancelledClaim ? "min-h-11" : undefined} onClick={() => setOpen(true)}>{title}</Button>
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}><DialogContent dir={i18n.dir()} className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{cancelledClaim
        ? text("يُسجّل وصول جديد على المطالبة نفسها ويتطلب توقيعًا ووصلًا جديدين. يبقى محضر الإلغاء الموقّع محفوظًا.", "Register a new arrival against the same claim with a new signature and receipt. The signed cancellation handover stays in the history.")
        : requirementsEnabled ? text("نموذج مراجعة مرتبط بالتسليم السابق، ولا يُعتمد حتى يوقّع العميل. سجّل الوصول الفعلي فقط.", "A review intake linked to the previous delivery remains unapproved until the customer signs. Register physical arrival only.") : text("زيارة جديدة مرتبطة بالتسليم السابق مع حفظ أي استثناء تشغيلي في سجل التدقيق. سجّل الوصول الفعلي فقط.", "A new visit linked to the previous delivery records any operational exception in the audit history. Register physical arrival only.")}</DialogDescription></DialogHeader>
      {cancelledClaim && <label>{arrivalLabel}
        <Input type="datetime-local" step="1" dir="ltr" value={returnAtInput} disabled={busy}
          min={formatWorkshopDateTimeInput(cancelledClaim.signedAt)} max={formatWorkshopDateTimeInput()}
          aria-invalid={returnAtInput !== "" && !occurredAt} onChange={event => { setReturnAtInput(event.target.value); setArrived(false); }} />
        {returnAtInput && !occurredAt && <span className="block text-sm text-destructive">{text("اختر وقت عودة صحيحًا بعد توقيع محضر الإلغاء وحتى الآن.", "Enter a valid return time after the cancellation handover was signed and no later than now.")}</span>}
      </label>}
      <label>{text("اسم مُسلّم المركبة الآن", "Vehicle delivered by now")}<Input value={person} maxLength={200} onChange={(e) => setPerson(e.target.value)} disabled={busy}/></label>
      <label>{text("سبب الرجوع للمراجعة", "Reason for return")}<Textarea value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} disabled={busy}/></label>
      <label>{text("حالة المركبة عند الرجوع", "Vehicle condition on return")}<Textarea value={condition} maxLength={2000} onChange={(e) => setCondition(e.target.value)} disabled={busy}/></label>
      <label>{text("قراءة العداد عند الرجوع (كم)", "Odometer on return (km)")}<Input dir="ltr" inputMode="numeric" value={mileage} maxLength={8} onChange={e => setMileage(e.target.value)} disabled={busy}/></label>
      <VehicleRunningStatusField value={runningStatus} onChange={setRunningStatus} disabled={busy} allowUnknown={!requirementsEnabled}/>
      <fieldset disabled={busy} className="space-y-2"><legend className="text-sm font-semibold">{text("هل توجد أضرار جديدة واضحة؟", "Is there clear new visible damage?")}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex min-h-12 items-center gap-2 rounded-lg border p-3"><input type="radio" name={`new-damage-${damageChoiceId}`} checked={newDamage === false} onChange={() => { setNewDamage(false); setNewDamageNotes(""); }}/><ShieldCheck className="h-5 w-5 text-green-700 dark:text-green-400" aria-hidden="true"/>{text("لا توجد أضرار جديدة ظاهرة", "No new visible damage")}</label>
          <label className="flex min-h-12 items-center gap-2 rounded-lg border p-3"><input type="radio" name={`new-damage-${damageChoiceId}`} checked={newDamage === true} onChange={() => setNewDamage(true)}/><AlertTriangle className="h-5 w-5 text-destructive" aria-hidden="true"/>{text("توجد أضرار جديدة ظاهرة", "New visible damage observed")}</label>
        </div>
      </fieldset>
      {newDamage && <label>{text("وصف الأضرار الجديدة", "New visible damage details")}<Textarea value={newDamageNotes} maxLength={2000} onChange={e => setNewDamageNotes(e.target.value)} disabled={busy}/></label>}
      <label>{text("ملاحظات العميل والأعمال المطلوب مراجعتها", "Customer notes and work to review")}<Textarea value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} disabled={busy}/></label>
      <label className="flex gap-2"><input type="checkbox" checked={arrived} onChange={(e) => setArrived(e.target.checked)} disabled={busy}/>{arrivalConfirmation}</label>
      {!requirementsEnabled && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{text("الشروط التشغيلية متوقفة بقرار المدير؛ ستبقى البيانات غير المدخلة غير مسجلة، ويُحفظ سبب الاستثناء في سجل التدقيق. يلزم تأكيد الوصول الفعلي.", "Operational requirements are disabled by the administrator. Missing observations remain unrecorded and the exception reason is audited. Physical arrival must still be confirmed.")}</p>}
      <Button disabled={busy || !arrived || invalidInput || (cancelledClaim && !occurredAt) || (requirementsEnabled && missingRequirements)} onClick={save}>{busy ? savingLabel : saveLabel}</Button>
    </DialogContent></Dialog></>;
}
